use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

pub(crate) const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_IMAGES_BYTES: usize = 6 * 1024 * 1024;
pub const MAX_IMAGES: usize = 12;

pub struct ImageAttachment {
    media_type: String,
    bytes: Vec<u8>,
}

impl ImageAttachment {
    pub(crate) fn from_base64(media_type: String, data: &str) -> Result<Self, String> {
        if data.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
            return Err("单张图片不能超过 4 MiB".into());
        }
        let bytes = STANDARD.decode(data).map_err(|_| "无法读取图片数据")?;
        Self::new(media_type, bytes)
    }

    pub(crate) fn new(media_type: String, bytes: Vec<u8>) -> Result<Self, String> {
        if bytes.len() > MAX_IMAGE_BYTES {
            return Err("单张图片不能超过 4 MiB".into());
        }
        let valid = match media_type.as_str() {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
            "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        };
        if !valid {
            return Err("图片数据与所选格式不匹配".into());
        }
        Ok(Self { media_type, bytes })
    }

    pub(crate) fn media_type(&self) -> &str {
        &self.media_type
    }

    pub(crate) fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub(crate) fn base64(&self) -> String {
        STANDARD.encode(&self.bytes)
    }

    pub(super) fn extension(&self) -> &str {
        match self.media_type.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            _ => unreachable!("validated image format"),
        }
    }

    fn claude_block(&self) -> Value {
        json!({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": self.media_type,
                "data": self.base64(),
            }
        })
    }
}

pub(super) fn claude_message(
    prompt: String,
    images: &[ImageAttachment],
    session: Option<&str>,
) -> String {
    let mut content: Vec<_> = images.iter().map(|image| image.claude_block()).collect();
    content.push(json!({"type": "text", "text": prompt}));
    let message = json!({
        "type": "user",
        "message": {"role": "user", "content": content},
        "parent_tool_use_id": null,
        "session_id": session.unwrap_or(""),
    });
    format!("{message}\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_serializes_images_as_native_content_blocks() {
        let image = ImageAttachment::from_base64("image/png".into(), "iVBORw0KGgo=").unwrap();
        let message = claude_message("下一行\n正文".into(), &[image], None);
        assert_eq!(message.lines().count(), 1);
        let message: Value = serde_json::from_str(&message).unwrap();
        assert_eq!(message["type"], "user");
        assert_eq!(
            message["message"]["content"][0]["source"]["media_type"],
            "image/png"
        );
        assert_eq!(
            message["message"]["content"][0]["source"]["data"],
            "iVBORw0KGgo="
        );
        assert_eq!(message["message"]["content"][1]["text"], "下一行\n正文");
    }
}
