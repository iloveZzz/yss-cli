use serde_json::{Value, json};

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(in crate::workbench) mod stdio;

pub(in crate::workbench) fn initialize_params(client_files: bool) -> Value {
    json!({
        "protocolVersion":1,
        "clientInfo":{"name":"yss-workbench","version":env!("CARGO_PKG_VERSION")},
        "clientCapabilities":{
            "fs":{"readTextFile":client_files,"writeTextFile":client_files},
            "terminal":false
        }
    })
}

pub(in crate::workbench) fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
}

pub(in crate::workbench) fn matches_reply(frame: &Value, id: u64) -> bool {
    frame.get("method").is_none() && frame["id"] == id
}

pub(in crate::workbench) fn callback_request(frame: &Value) -> Option<(&str, &Value)> {
    frame["method"].as_str().zip(frame.get("id"))
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(in crate::workbench) fn deny_permission(method: &str, id: &Value) -> Value {
    if method == "session/request_permission" {
        json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})
    } else {
        json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Capability unavailable"}})
    }
}
