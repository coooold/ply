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

#[test]
fn claude_reconciles_streamed_actions_and_text_with_the_final_result() {
    let (result, events) = process_events(
        "Claude",
        &[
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
            json!({"id":"read","title":"读取文件","status":"running"}),
            json!({"id":"read","title":"读取文件","detail":"README.md","status":"running"}),
            json!({"id":"read","title":"读取文件","detail":"README.md","status":"done"}),
            json!({"type":"text","text":"读取"}),
            json!({"type":"text","text":"读取完成"}),
            json!({"type":"text","text":"读取完成。"}),
        ]
    );
}
