use super::*;
use chrono::Utc;
use files::Target;
use regex::Regex;
use std::collections::HashSet;

const SIZE_UNIT: u64 = 1024;
const UNITS: [&str; 7] = ["B", "Ki", "Mi", "Gi", "Ti", "Pi", "Ei"];
const RATE_ERROR: &str = "Invalid bandwidth rate.";
fn amount(s: &str) -> Result<(String, i64), String> {
    let unlimited = ("off".to_string(), -1);
    if s.eq_ignore_ascii_case("off") {
        return Ok(unlimited);
    }
    let mut number = s;
    let mut scale = 1;
    for (index, unit) in UNITS.iter().enumerate().rev() {
        let lower = s.to_lowercase();
        if let Some(suffix) = [format!("{unit}B"), unit.to_string(), unit[..1].to_string()]
            .into_iter()
            .find(|u| lower.ends_with(&u.to_lowercase()))
        {
            number = &s[..s.len() - suffix.len()];
            scale = index;
            break;
        }
    }
    let bytes = number
        .replace('_', "")
        .parse::<f64>()
        .map_err(|_| RATE_ERROR)?
        * SIZE_UNIT.pow(scale as u32) as f64;
    if !(0.0..i64::MAX as f64).contains(&bytes) {
        return Err(RATE_ERROR.into());
    }
    let count = bytes as i64;
    if count == 0 {
        return Ok(unlimited);
    }
    let index = (0..UNITS.len())
        .rev()
        .find(|i| count as u64 >= SIZE_UNIT.pow(*i as u32))
        .unwrap_or_default();
    let n = count as f64 / SIZE_UNIT.pow(index as u32) as f64;
    let rate = if n.fract() == 0.0 {
        n.to_string()
    } else {
        format!("{n:.3}")
    };
    Ok((rate + UNITS[index], count))
}
pub(super) fn limit(rate: &str) -> Result<Value, String> {
    let (tx, rx) = rate.split_once(':').unwrap_or((rate, rate));
    let (up, a) = amount(tx)?;
    let (down, b) = amount(rx)?;
    Ok(
        json!({"rate":if a==b{up}else{format!("{up}:{down}")},"bytesPerSecondTx":a,"bytesPerSecondRx":b}),
    )
}
fn glob(rule: &str) -> Result<Regex, String> {
    let escaped = regex::escape(rule.trim_start_matches('/'))
        .replace(r"\*\*", ".*")
        .replace(r"\*", "[^/]*")
        .replace(r"\?", "[^/]");
    Regex::new(&format!("^{escaped}$")).map_err(|_| "Invalid exclude rule.".into())
}
impl Demo {
    fn record(&mut self, name: &str, entry: &Value, from: &Target, to: &Target) {
        let bytes = entry["Size"].as_u64().unwrap_or_default();
        for (key, count) in [
            ("bytes", bytes),
            ("totalBytes", bytes),
            ("transfers", 1),
            ("totalTransfers", 1),
        ] {
            self.stats[key] = json!(self.stats[key].as_u64().unwrap_or_default() + count);
        }
        let now = Utc::now().to_rfc3339();
        self.history.push(json!({"name":name,"size":bytes,"bytes":bytes,"checked":false,"srcFs":from.fs(),"dstFs":to.fs(),"started_at":now,"completed_at":now}));
    }
    fn copy(
        &mut self,
        src: &Target,
        dst: &Target,
        entry: &Value,
        moving: bool,
        immutable: bool,
    ) -> Result<(), String> {
        if src.remote == dst.remote && src.path == dst.path {
            return Ok(());
        }
        if let Some(existing) = self.files.item(dst)
            && (existing["IsDir"] != entry["IsDir"] || immutable && entry["IsDir"] == false)
        {
            return Err("The destination already exists.".into());
        }
        let mut row = entry.clone();
        row["ID"] = json!(Uuid::new_v4().to_string());
        self.files.write(dst, &row, &self.data)?;
        if moving && entry["IsDir"] == false {
            self.files.remove(src, false, &self.data)?;
        }
        Ok(())
    }
    pub(super) fn transfer(&mut self, method: &str, p: &Value) -> Result<Value, String> {
        let src = self.files.target(&p["srcFs"])?;
        let dst = self.files.target(&p["dstFs"])?;
        let moving = matches!(method, "sync/move" | "operations/movefile");
        let immutable = p["_config"]["Immutable"] == true;
        if method.starts_with("operations/") {
            let name = text(&p["srcRemote"]);
            let from = src.sub(name);
            let to = dst.sub(text(&p["dstRemote"]));
            let item = self
                .files
                .item(&from)
                .filter(|e| e["IsDir"] == false)
                .ok_or("Source file does not exist.")?;
            self.copy(&from, &to, &item, moving, immutable)?;
            self.record(name, &item, &src, &dst);
            return Ok(json!({}));
        }
        if p["_config"]["DryRun"] == true || src == dst {
            return Ok(json!({}));
        }
        if self.files.item(&src).is_none_or(|e| e["IsDir"] != true) {
            return Err("Source folder does not exist.".into());
        }
        let rules = p["_filter"]["ExcludeRule"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| glob(text(v)))
            .collect::<Result<Vec<_>, _>>()?;
        let excluded = |name: &str| {
            rules.iter().any(|r| {
                r.is_match(name) || r.is_match(name.rsplit('/').next().unwrap_or_default())
            })
        };
        let mut items = self.files.children(&src, true);
        items.sort_by_key(|v| text(&v["Path"]).len());
        self.files.mkdir(&dst, &self.data)?;
        let mut paths = HashSet::new();
        let mut dirs = vec![src.clone()];
        for entry in items {
            let name = text(&entry["Path"])[src.path.len()..].trim_start_matches('/');
            if excluded(name) {
                continue;
            }
            let from = src.sub(name);
            let to = dst.sub(name);
            self.copy(&from, &to, &entry, moving, immutable)?;
            if entry["IsDir"] == true {
                dirs.push(from);
            } else {
                self.record(name, &entry, &src, &dst);
            }
            paths.insert(to.path);
        }
        if moving && p["deleteEmptySrcDirs"] == true {
            for dir in dirs.iter().rev() {
                if self.files.children(dir, false).is_empty() {
                    self.files.remove(dir, true, &self.data)?;
                }
            }
        } else if method == "sync/sync" {
            let mut contents = self.files.children(&dst, true);
            contents.sort_by_key(|v| std::cmp::Reverse(text(&v["Path"]).len()));
            for entry in contents {
                let path = text(&entry["Path"]);
                let name = path[dst.path.len()..].trim_start_matches('/');
                let target = dst.sub(name);
                if !paths.contains(path)
                    && !excluded(name)
                    && self.files.children(&target, false).is_empty()
                {
                    self.files
                        .remove(&target, entry["IsDir"] == true, &self.data)?;
                }
            }
        }
        Ok(json!({}))
    }
}
