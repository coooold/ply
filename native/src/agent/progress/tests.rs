use super::*;

fn process_events(agent: &str, lines: &[Value]) -> (TurnStream, Vec<Value>) {
    let mut stream = TurnStream::default();
    let mut events = Vec::new();
    for line in lines {
        stream.line(agent, line.to_string().as_bytes(), &mut |event| {
            events.push(event)
        });
    }
    (stream, events)
}

#[test]
fn only_provider_errors_report_a_full_native_context() {
    let resume = QuestionOptions {
        session: Some("previous"),
        ..Default::default()
    };
    for (agent, event) in [
        (
            "Codex",
            json!({"type":"turn.failed","error":{"code":"context_length_exceeded"}}),
        ),
        (
            "Codex",
            json!({"type":"turn.failed","error":{"message":"Codex ran out of room in the model's context window."}}),
        ),
        (
            "Claude",
            json!({"type":"result","is_error":true,"result":"Prompt is too long"}),
        ),
        (
            "Claude",
            json!({"type":"result","subtype":"error_during_execution","errors":[r#"API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 300000 tokens > 200000 maximum"}}"#]}),
        ),
    ] {
        let (stream, _) = process_events(agent, &[event]);
        assert!(stream.failed, "{agent}");
        assert!(
            cli_failure(
                agent,
                &resume,
                b"",
                &stream.diagnostics,
                stream.context_full
            )
            .contains("原生会话上下文已满"),
            "{agent}"
        );
        assert!(
            !cli_failure(
                agent,
                &QuestionOptions::default(),
                b"",
                &stream.diagnostics,
                stream.context_full
            )
            .contains("原生会话上下文已满"),
            "{agent} new session"
        );
    }

    let (stream, _) = process_events(
        "Claude",
        &[
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"Prompt is too long"}]}}),
            json!({"type":"result","is_error":false,"result":"Prompt is too long"}),
        ],
    );
    assert!(!stream.failed && !stream.context_full);
    assert_eq!(stream.latest, "Prompt is too long");
}

#[test]
fn resume_classifies_missing_cli_history() {
    let resume = QuestionOptions {
        session: Some("previous"),
        ..Default::default()
    };
    for error in [
        "No saved session found with ID abc",
        "no thread with id: abc",
    ] {
        assert!(
            cli_failure("Codex", &resume, error.as_bytes(), b"", false).contains("原生会话不可用"),
            "{error}"
        );
    }
}

#[test]
fn command_start_failure_survives_a_completed_turn() {
    let (_, events) = process_events(
        "Codex",
        &[
            json!({"type":"item.completed","item":{"id":"c","type":"command_execution","command":"node --version","exit_code":-1,"aggregated_output":"Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback"}}),
            json!({"type":"turn.completed"}),
        ],
    );
    assert_eq!(events[0]["status"], "failed");
    let detail = events[0]["detail"].as_str().unwrap();
    assert!(detail.contains("退出码 -1") && detail.contains("服务不可用"));
}

#[cfg(unix)]
#[test]
fn codex_reports_process_and_turn_start_before_the_first_public_action() {
    let mut command = Command::new("/bin/sh");
    command.args([
        "-c",
        r#"printf '%s\n' \
          '{"type":"turn.started"}' \
          '{"type":"item.completed","item":{"id":"r","type":"reasoning","text":"private"}}' \
          '{"type":"item.started","item":{"id":"c","type":"command_execution","command":"pwd"}}' \
          '{"type":"item.completed","item":{"id":"c","type":"command_execution","command":"pwd","exit_code":0}}' \
          '{"type":"item.completed","item":{"id":"m","type":"agent_message","text":"done"}}'"#,
    ]);
    let mut events = Vec::new();
    let reply = run(
        command,
        String::new(),
        "Codex",
        &QuestionOptions::default(),
        |event| events.push(event),
        || false,
    );
    assert_eq!(reply.as_deref(), Ok("done"));
    assert_eq!(
        events,
        [
            json!({"type":"phase","phase":"started"}),
            json!({"type":"phase","phase":"processing"}),
            json!({"id":"c","title":"执行命令","detail":"pwd","status":"running"}),
            json!({"id":"c","title":"执行命令","detail":"退出码 0 · pwd","status":"done"}),
            json!({"type":"text","text":"done"}),
        ],
    );
}

#[test]
fn claude_reconciles_streamed_actions_and_text_with_the_final_result() {
    let (result, events) = process_events(
        "Claude",
        &[
            json!({"type":"stream_event","event":{"type":"message_start"}}),
            json!({"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"read","name":"Read","input":{}}}}),
            json!({"type":"assistant","message":{"content":[{"type":"thinking","thinking":"private"},{"type":"tool_use","id":"read","name":"Read","input":{"file_path":"README.md"}}]}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"read","is_error":false,"content":"private"}]}}),
            json!({"type":"stream_event","event":{"type":"message_start"}}),
            json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"读取"}}}),
            json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"private"}}}),
            json!({"type":"stream_event","parent_tool_use_id":"nested","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"private"}}}),
            json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"完成"}}}),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"读取完成"}]}}),
            json!({"type":"result","subtype":"success","is_error":false,"result":"读取完成。"}),
        ],
    );
    assert_eq!(result.latest, "读取完成。");
    assert_eq!(
        events,
        [
            json!({"type":"phase","phase":"processing"}),
            json!({"id":"read","title":"读取文件","status":"running"}),
            json!({"id":"read","title":"读取文件","detail":"README.md","status":"running"}),
            json!({"id":"read","title":"读取文件","detail":"README.md","status":"done"}),
            json!({"type":"text","text":"读取"}),
            json!({"type":"text","text":"读取完成"}),
            json!({"type":"text","text":"读取完成。"}),
        ]
    );
}
