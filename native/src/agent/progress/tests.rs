use super::*;
use std::cell::Cell;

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
fn provider_thread_ids_are_exposed_as_session_events() {
    for (agent, event) in [
        ("Codex", json!({"type":"thread.started","thread_id":"run-a"})),
        ("Claude", json!({"type":"system","subtype":"init","session_id":"run-a"})),
    ] {
        let (_, events) = process_events(agent, &[event]);
        assert_eq!(events, [json!({"type":"session","id":"run-a"})]);
    }
}

#[test]
fn provider_usage_uses_reported_counts_and_preserves_missing_fields() {
    let (_, codex) = process_events(
        "Codex",
        &[
            json!({"type":"turn.completed","usage":{"input_tokens":140,"cached_input_tokens":100,"cache_write_input_tokens":10,"output_tokens":20,"reasoning_output_tokens":10}}),
            json!({"type":"turn.completed","usage":{"input_tokens":-1}}),
        ],
    );
    assert_eq!(
        codex,
        [json!({"type":"usage","usage":{
            "inputTokens":140,"cacheReadTokens":100,"cacheWriteTokens":10,"outputTokens":20,"reasoningTokens":10
        }})]
    );

    let (_, claude) = process_events(
        "Claude",
        &[
            json!({"type":"result","parent_tool_use_id":"nested","usage":{"input_tokens":9999},"total_cost_usd":9}),
            json!({"type":"result","usage":{"input_tokens":10,"cache_creation_input_tokens":5,"cache_read_input_tokens":100,"output_tokens":0},"total_cost_usd":0.0012}),
            json!({"type":"result","is_error":true,"total_cost_usd":0}),
        ],
    );
    assert_eq!(
        claude,
        [
            json!({"type":"usage","usage":{"inputTokens":115,"cacheReadTokens":100,"cacheWriteTokens":5,"outputTokens":0,"costUsd":0.0012}}),
            json!({"type":"usage","usage":{"costUsd":0.0}}),
        ]
    );
}

#[test]
fn codex_uses_public_items_and_tracks_failed_commands() {
    let (result, events) = process_events(
        "Codex",
        &[
            json!({"type":"item.completed","item":{"id":"thinking","type":"reasoning","text":"private"}}),
            json!({"type":"item.started","item":{"id":"job","type":"command_execution","command":"rg --files"}}),
            json!({"type":"item.updated","item":{"id":"job","type":"command_execution","aggregated_output":"private"}}),
            json!({"type":"item.completed","item":{"id":"job","type":"command_execution","exit_code":2,"status":"completed","aggregated_output":"private"}}),
            json!({"type":"item.completed","item":{"id":"change","type":"file_change","status":"completed","changes":[{"path":"src/main.rs","content":"private"}]}}),
            json!({"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"已就绪"}}),
            json!({"type":"turn.completed"}),
        ],
    );
    assert_eq!(result.latest, "已就绪");
    assert_eq!(
        events,
        [
            json!({"id":"job","title":"执行命令","detail":"rg --files","status":"running"}),
            json!({"id":"job","title":"执行命令","detail":"rg --files","status":"failed"}),
            json!({"id":"change","title":"更改文件","detail":"src/main.rs","status":"done"}),
            json!({"type":"text","text":"已就绪"}),
        ]
    );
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

#[test]
fn provider_errors_are_kept_out_of_progress() {
    for (agent, line) in [
        (
            "Codex",
            json!({"type":"turn.failed","error":{"message":"authentication_error: private"}}),
        ),
        (
            "Claude",
            json!({"type":"result","subtype":"error_during_execution","is_error":true,"errors":["authentication_error: private"]}),
        ),
    ] {
        let (result, events) = process_events(agent, &[line]);
        assert!(result.failed);
        assert!(events.is_empty());
        assert!(
            cli_failure(agent, &QuestionOptions::default(), &[], &result.diagnostics)
                .contains("账户验证失败")
        );
    }
}

#[test]
fn cancellation_terminates_a_cli_and_its_child_after_reporting_an_action() {
    let temp = tempfile::tempdir().unwrap();
    let marker = temp.path().join("still-running");
    let script = temp.path().join("cli.cjs");
    std::fs::write(&script, r#"
const { spawn } = require('node:child_process');
spawn(process.execPath, ['-e', 'setTimeout(() => require("node:fs").writeFileSync(process.argv[1], "unexpected"), 1000)', process.argv[2]], { stdio: 'inherit' });
console.log(JSON.stringify({ type: 'item.started', item: { id: 'job', type: 'command_execution', command: 'fixture' } }));
setTimeout(() => {}, 5000);
"#).unwrap();
    let mut command = Command::new("node");
    command.arg(script).arg(&marker);
    let cancelled = Cell::new(false);
    let mut events = Vec::new();
    let result = run(
        command,
        "hello".into(),
        "Codex",
        &QuestionOptions::default(),
        |event| {
            if event["status"] == "running" {
                cancelled.set(true);
            }
            events.push(event);
        },
        || cancelled.get(),
    );
    assert_eq!(result.unwrap_err(), CANCELLED);
    assert_eq!(events.len(), 2);
    assert_eq!(events[1]["status"], "failed");
    thread::sleep(Duration::from_millis(1250));
    assert!(!marker.exists());
}
