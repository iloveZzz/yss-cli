//! The paired template has one definition section. Match the online reader's
//! source lines and digests without treating later reports as definitions.
use super::*;

fn number(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

// Reading accepts the historical AC-E01, AC-32a and AV-AC01 spellings.
pub(super) fn identifier(id: &str) -> bool {
    if let Some(n) = id.strip_prefix("AV-AC") {
        return number(n);
    }
    let Some((prefix, tail)) = id.rsplit_once('-') else {
        return false;
    };
    let mut modules = prefix.split('-');
    let kind = modules.next();
    if !matches!(kind, Some("FR" | "AC"))
        || !modules.all(|s| {
            s.starts_with(|c: char| c.is_ascii_uppercase())
                && s.bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        })
    {
        return false;
    }
    let seq = tail
        .strip_prefix(|c: char| c.is_ascii_uppercase())
        .unwrap_or(tail);
    number(seq)
        || kind == Some("AC")
            && seq
                .strip_suffix(|c: char| c.is_ascii_lowercase())
                .is_some_and(number)
}

const SECTION: &str = "## 需求与验收";
fn header(line: &str) -> bool {
    line.trim()
        .trim_matches('|')
        .split('|')
        .map(str::trim)
        .take(5)
        .eq([
            "验收编号",
            "对应需求",
            "前提与操作",
            "可观察结果及不变项",
            "验收方式",
        ])
}

// spec-scope.ts removes comments from the fragment but keeps their line numbers.
// A fenced example belongs to the source text, never to the index of definitions.
pub(super) fn parse(text: &str) -> Option<Result<BTreeMap<String, Value>>> {
    if !text.contains(SECTION) || !text.contains("可观察结果及不变项") {
        return None;
    }
    let mut source = String::with_capacity(text.len());
    let mut tail = text;
    while let Some((before, rest)) = tail.split_once("<!--") {
        let Some((comment, after)) = rest.split_once("-->") else {
            return Some(Err(invalid("请核对规格中未闭合的注释")));
        };
        source.push_str(before);
        source.extend(comment.chars().filter(|c| *c == '\n'));
        tail = after;
    }
    source.push_str(tail);
    let raw: Vec<_> = source.lines().collect();
    let mut lines = raw.clone();
    let mut fence: Option<&str> = None;
    for line in &mut lines {
        let s = line.trim();
        if let Some(prefix) = fence {
            if s.strip_prefix(prefix)
                .is_some_and(|rest| rest.bytes().all(|b| b == prefix.as_bytes()[0]))
            {
                fence = None;
            }
        } else if s.starts_with("~~~") || s.starts_with("```") {
            let n = s.bytes().take_while(|b| *b == s.as_bytes()[0]).count();
            fence = Some(&s[..n]);
        } else {
            continue;
        }
        *line = "";
    }
    let mut inside = false;
    for line in &lines {
        let s = line.trim();
        if s.starts_with("## ") || s.starts_with("# ") {
            inside = s == SECTION;
        } else if inside && header(s) {
            return Some(extract(&raw, &lines));
        }
    }
    None
}

fn supplement(title: &str) -> bool {
    let first = title
        .split([' ', '　', '：', ':', '（', '('])
        .next()
        .unwrap_or("");
    matches!(
        first,
        "补充对照" | "比较与通过标准" | "补充条件" | "验收细则"
    ) || title.starts_with('的') && (title.ends_with("验收步骤") || title.ends_with("分支对照"))
}

fn distinct<'a>(ids: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = BTreeSet::new();
    ids.filter(|id| seen.insert(*id)).collect()
}

fn dependencies<'a>(row: &'a str, id: &str) -> Result<Vec<&'a str>> {
    let mut columns = row.strip_prefix('|').unwrap_or(row).split('|');
    // A complex first cell could shift the dependency column. Never guess it.
    if columns.next().is_none_or(|cell| cell.contains(['\\', '`'])) {
        return Err(invalid("请核对验收编号与场景名").at(id));
    }
    let refs = distinct(columns.next().unwrap_or("").split('、').map(str::trim));
    if !refs.iter().all(|r| r.starts_with("FR-") && identifier(r)) {
        return Err(invalid("验收缺少明确规则关联").at(id));
    }
    Ok(refs)
}

fn divider(line: &str) -> bool {
    let cells: Vec<_> = line.trim().trim_matches('|').split('|').collect();
    cells.len() >= 5
        && cells.iter().all(|c| {
            let d = c.trim().trim_matches(':');
            d.len() >= 2 && d.bytes().all(|b| b == b'-')
        })
}

fn definitions<'a>(lines: &[&'a str]) -> Result<Vec<(usize, &'a str)>> {
    let mut inside = false;
    let mut table = false;
    let mut defs = vec![];
    for (i, source) in lines.iter().enumerate() {
        let line = source.trim();
        if line.starts_with("## ") || line.starts_with("# ") {
            inside = line == SECTION;
            table = false;
        }
        if !inside {
            continue;
        }
        if header(line) {
            if !lines.get(i + 1).is_some_and(|s| divider(s)) {
                return Err(invalid("验收表缺少有效分隔行"));
            }
            table = true;
            continue;
        }
        if !line.starts_with('|') {
            table = false;
        }
        let Some(label) = line
            .strip_prefix("### ")
            .or_else(|| line.strip_prefix("#### "))
            .or_else(|| line.strip_prefix("##### "))
            .or_else(|| line.strip_prefix('|'))
        else {
            continue;
        };
        let label = label.trim_start().trim_start_matches("**");
        let id = label
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
            .next()
            .unwrap_or("");
        if !identifier(id) {
            if table && !divider(line) {
                return Err(invalid("验收行缺少有效的验收编号"));
            }
            continue;
        }
        if line.starts_with("#### ")
            && id.starts_with("FR-")
            && label[id.len()..].trim().starts_with("补充")
        {
            continue;
        }
        if line.starts_with("##### ") {
            let title = label[id.len()..].trim();
            if !supplement(title) || title.contains("FR-") || id.starts_with("FR-") {
                return Err(invalid("请核对补充对照与原条件").at(id));
            }
        } else if table == id.starts_with("FR-") || !table && !line.starts_with("### ") {
            return Err(invalid("请核对需求标题或验收行").at(id));
        }
        defs.push((i, id));
    }
    Ok(defs)
}

struct Part<'a> {
    line: usize,
    body: String,
    refs: Vec<&'a str>,
}

fn extract(raw: &[&str], lines: &[&str]) -> Result<BTreeMap<String, Value>> {
    let defs = definitions(lines)?;
    let mut records: BTreeMap<&str, Part> = BTreeMap::new();
    let mut extended = BTreeSet::new();
    for (index, &(start, id)) in defs.iter().enumerate() {
        let end = defs.get(index + 1).map_or(lines.len(), |v| v.0);
        let line = lines[start].trim();
        if line.starts_with("##### ") {
            let Some(part) = records.get_mut(id) else {
                return Err(invalid("补充对照缺少原条件").at(id));
            };
            if !extended.insert(id) {
                return Err(invalid("重复的补充对照").at(id));
            }
            part.body.push('\n');
            part.body.push_str(line);
            for s in lines[start + 1..end]
                .iter()
                .map(|s| s.trim())
                .take_while(|s| !s.starts_with('#') && !header(s))
                .filter(|s| !s.is_empty())
            {
                part.body.push('\n');
                part.body.push_str(s);
            }
            continue;
        }
        let (body, refs) = if id.starts_with("FR-") {
            // Fenced examples cannot introduce definitions but their contents
            // are part of the source text of a requirement.
            let len = raw[start + 1..end]
                .iter()
                .take_while(|s| !["# ", "## ", "### "].iter().any(|p| s.starts_with(p)))
                .count();
            let block = &raw[start..=start + len];
            let refs = distinct(
                block
                    .iter()
                    .flat_map(|line| {
                        line.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
                    })
                    .filter(|s| s.starts_with("FR-") && *s != id && identifier(s)),
            );
            (block.join("\n").trim_end().to_owned(), refs)
        } else {
            (line.to_owned(), dependencies(line, id)?)
        };
        if records
            .insert(
                id,
                Part {
                    line: start + 1,
                    body,
                    refs,
                },
            )
            .is_some()
        {
            return Err(invalid("条款定义重复").at(id));
        }
    }
    for (id, part) in &records {
        if !id.starts_with("FR-") && part.refs.iter().any(|r| !records.contains_key(r)) {
            return Err(invalid("验收对应的需求不存在").at(id));
        }
    }
    Ok(records
        .into_iter()
        .map(|(id, p)| {
            (
                id.to_owned(),
                json!({
                    "id":id, "kind":if id.starts_with("FR-"){"fr"}else{"ac"},"line":p.line,
                    "hash":hash(p.body.as_bytes()),"bytes":p.body.len(),"refs":p.refs,"materials":[]
                }),
            )
        })
        .collect())
}
