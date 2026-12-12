use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header::{ACCEPT, CONTENT_ENCODING, CONTENT_TYPE, LOCATION},
    redirect::Policy,
    Client, StatusCode, Url,
};
use std::{
    io,
    net::{IpAddr, ToSocketAddrs},
    sync::Arc,
    time::{Duration, Instant},
};

const MAX_URL_BYTES: usize = 4096;
const MAX_BODY_BYTES: usize = 512 * 1024;
const MAX_REDIRECTS: usize = 3;
const TIMEOUT: Duration = Duration::from_secs(12);
const PUBLIC_ONLY: &str = "需求链接必须指向公开的 HTTP 或 HTTPS 地址";
const TEXT_ONLY: &str = "需求链接必须返回 HTML 或纯文本";
const TOO_LARGE: &str = "需求链接内容超过 512 KiB";

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        IpAddr::V6(ip) => {
            let [first, second, ..] = ip.segments();
            first & 0xe000 == 0x2000
                && !matches!(
                    (first, second),
                    (0x2001, 0..=0x01ff | 0x0db8) | (0x2002, _) | (0x3fff, 0..=0x0fff)
                )
        }
    }
}

fn validate(url: &Url) -> Result<(), String> {
    if url.as_str().len() > MAX_URL_BYTES {
        return Err("需求链接过长".into());
    }
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(PUBLIC_ONLY.into());
    }
    let host = url.host_str().ok_or(PUBLIC_ONLY)?;
    if let Ok(ip) = host.trim_matches(['[', ']']).parse() {
        return is_public(ip)
            .then_some(())
            .ok_or_else(|| PUBLIC_ONLY.into());
    }
    let host = host.trim_end_matches('.');
    if !host.contains('.') || host.ends_with(".localhost") || host.ends_with(".local") {
        return Err(PUBLIC_ONLY.into());
    }
    Ok(())
}

struct PublicDns;

impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        // Resolve once and return the checked socket addresses to the HTTP connector.
        let fqdn = format!("{}.", name.as_str().trim_end_matches('.'));
        Box::pin(async move {
            let addresses = tauri::async_runtime::spawn_blocking(move || {
                let addresses: Vec<_> = (fqdn.as_str(), 0).to_socket_addrs()?.collect();
                if addresses.is_empty() || addresses.iter().any(|addr| !is_public(addr.ip())) {
                    return Err(io::Error::new(io::ErrorKind::PermissionDenied, PUBLIC_ONLY));
                }
                Ok(addresses)
            })
            .await??;
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "读取需求链接超时".into()
    } else {
        "无法访问需求链接，请检查地址和网络连接".into()
    }
}

#[tauri::command]
pub async fn read_requirement_link(url: String) -> Result<String, String> {
    if url.len() > MAX_URL_BYTES {
        return Err("需求链接过长".into());
    }
    let mut url = Url::parse(url.trim()).map_err(|_| PUBLIC_ONLY)?;
    validate(&url)?;
    let client = Client::builder()
        .no_proxy()
        .referer(false)
        .dns_resolver(Arc::new(PublicDns))
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(request_error)?;
    let start = Instant::now();
    let mut redirects = 0;
    loop {
        let remaining = TIMEOUT.saturating_sub(start.elapsed());
        if remaining.is_zero() {
            return Err("读取需求链接超时".into());
        }
        let mut response = client
            .get(url.clone())
            .header(
                ACCEPT,
                "text/html, application/xhtml+xml, text/plain, text/markdown",
            )
            .timeout(remaining)
            .send()
            .await
            .map_err(request_error)?;
        if matches!(
            response.status(),
            StatusCode::MOVED_PERMANENTLY
                | StatusCode::FOUND
                | StatusCode::SEE_OTHER
                | StatusCode::TEMPORARY_REDIRECT
                | StatusCode::PERMANENT_REDIRECT
        ) {
            if redirects == MAX_REDIRECTS {
                return Err("需求链接重定向次数过多".into());
            }
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or("需求链接的重定向地址无效")?;
            let target = url.join(location).map_err(|_| "需求链接的重定向地址无效")?;
            validate(&target)?;
            if url.scheme() == "https" && target.scheme() == "http" {
                return Err("需求链接重定向到了未加密的地址".into());
            }
            url = target;
            redirects += 1;
            continue;
        }
        if !response.status().is_success() {
            return Err(format!("需求链接返回 HTTP {}", response.status().as_u16()));
        }
        let mime = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        let mime = mime
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            mime.as_str(),
            "text/html" | "application/xhtml+xml" | "text/plain" | "text/markdown"
        ) || response
            .headers()
            .get(CONTENT_ENCODING)
            .is_some_and(|value| !value.as_bytes().eq_ignore_ascii_case(b"identity"))
        {
            return Err(TEXT_ONLY.into());
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_BODY_BYTES as u64)
        {
            return Err(TOO_LARGE.into());
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(request_error)? {
            if chunk.len() > MAX_BODY_BYTES - body.len() {
                return Err(TOO_LARGE.into());
            }
            body.extend_from_slice(&chunk);
        }
        let text = String::from_utf8_lossy(&body);
        if text.trim().is_empty() || text.contains('\0') {
            return Err("需求链接未返回可读取的正文".into());
        }
        return Ok(text.into_owned());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_link_destinations_to_public_http() {
        for address in [
            "file:///document.md",
            "https://user:password@example.com/",
            "http://localhost/",
            "http://device.local/",
            "http://127.0.0.1/",
            "http://10.1.2.3/",
            "http://100.100.0.1/",
            "http://169.254.169.254/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[fd00::1]/",
        ] {
            assert!(
                validate(&Url::parse(address).unwrap()).is_err(),
                "{address}"
            );
        }
        for address in ["http://example.com/", "https://[2606:4700:4700::1111]/"] {
            assert!(validate(&Url::parse(address).unwrap()).is_ok(), "{address}");
        }
    }
}
