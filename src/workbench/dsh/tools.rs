const GENERIC_FAILURE: &str = "DeepSeek Harness 报告工具执行失败。";

#[derive(Clone, Copy)]
pub(in crate::workbench) struct Failure {
    pub code: &'static str,
    pub message: &'static str,
    pub hint: Option<&'static str>,
}

pub(in crate::workbench) fn legacy_failure(
    operation: &str,
    error: &str,
    read_only: bool,
) -> Option<Failure> {
    (error == GENERIC_FAILURE && read_only && matches!(operation, "edit" | "write"))
        .then_some(failure("read_only"))
}

fn failure(code: &str) -> Failure {
    let (code, message, hint) = match code {
        "read_only" => (
            "read_only",
            "本轮只读，未授权写入主工程。",
            Some("在「运行设置」选择「编辑」后，重新发送本轮任务。"),
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "edit_match" => (
            "edit_match",
            "待替换文本须恰好匹配一次",
            Some("重新读取文件，选择一段完整且唯一的旧文本。"),
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "file_not_observed" => (
            "file_not_observed",
            "写入前请重新读取此文件，确认采用原工程的最新内容",
            Some("用工作台的读取工具读取目标文件，再次提交编辑。"),
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "invalid_path" => (
            "invalid_path",
            "非法相对路径",
            Some("填写主工程内的相对路径，避免绝对路径和上级目录。"),
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "protected_path" => ("protected_path", "工作台文件工具无法访问此受保护路径", None),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "path_outside_scope" => ("path_outside_scope", "路径不在本轮所选工程内", None),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "path_not_reviewable" => (
            "path_not_reviewable",
            "此 Git 忽略文件不在本轮可审阅快照中",
            None,
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "missing_path" => (
            "missing_path",
            "文件不存在或已移动。",
            Some("重新核对目标路径。"),
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "permission_denied" => ("permission_denied", "本机权限拒绝了此工具操作。", None),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "native_write" => (
            "native_write",
            "DeepSeek Harness 的内置编辑工具无法写入原工程。",
            Some("请使用本轮的工作台文件工具执行编辑。"),
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "repository_changed" => (
            "repository_changed",
            "本轮工程或文件基线已变化。",
            Some("核对工程及文件的当前状态后重试。"),
        ),
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        "invalid_arguments" => ("invalid_arguments", "文件操作缺少必要的文本参数。", None),
        _ => ("tool_failed", GENERIC_FAILURE, None),
    };
    Failure {
        code,
        message,
        hint,
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) fn mcp_failure(error: &crate::error::YssError) -> Failure {
    use crate::error::ErrorCode;
    if error
        .context
        .get("kind")
        .is_some_and(|kind| kind == "PermissionDenied")
    {
        return failure("permission_denied");
    }
    let code = error.context.get("piErrorCode").map(String::as_str);
    failure(code.unwrap_or(match error.code {
        ErrorCode::ConcurrentChange | ErrorCode::Conflict => "repository_changed",
        ErrorCode::UnsafePath => "protected_path",
        _ => "tool_failed",
    }))
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) fn diagnose(
    update: &serde_json::Value,
    title: Option<&str>,
    operation: &str,
    read_only: bool,
) -> Failure {
    if matches!(title, Some("edit" | "write" | "apply_patch")) {
        return failure(if read_only {
            "read_only"
        } else {
            "native_write"
        });
    }
    // Publish selected diagnostic categories only. ACP tool content can contain
    // source text, commands, credentials, or other model-visible material.
    let outputs = update["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry["content"]["text"].as_str());
    let mcp = matches!(
        title,
        Some("mcp__yss__read" | "mcp__yss__edit" | "mcp__yss__write")
    );
    for output in outputs {
        let text = output.chars().take(2048).collect::<String>();
        if mcp
            && let Some((_, rest)) = text.split_once("[YSS:")
            && let Some((code, _)) = rest.split_once(']')
        {
            return failure(code);
        }
        let text = text.to_ascii_lowercase();
        if [
            "permission denied",
            "operation not permitted",
            "eperm",
            "eacces",
            "read-only",
        ]
        .iter()
        .any(|pattern| text.contains(pattern))
        {
            return failure(match (mcp, operation, read_only) {
                (false, "edit" | "write", true) => "read_only",
                (false, "edit" | "write", false) => "native_write",
                _ => "permission_denied",
            });
        }
        if text.contains("no such file") || text.contains("enoent") {
            return failure("missing_path");
        }
    }
    legacy_failure(operation, GENERIC_FAILURE, read_only).unwrap_or_else(|| failure("tool_failed"))
}
