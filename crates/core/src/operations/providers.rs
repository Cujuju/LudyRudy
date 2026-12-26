use super::*;
use regex::Regex;
use std::sync::LazyLock;
const POPULAR: [&str; 12] = [
    "drive", "crypt", "s3", "b2", "onedrive", "dropbox", "sftp", "webdav", "box", "pcloud", "mega",
    "local",
];
static PASSWORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new("(?i)secret|password|token|pass$|private_key|key_pem|(?:api_key|sse_customer_key)$")
        .unwrap()
});

pub(super) fn option_name(name: &str) -> bool {
    name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn spec(opt: &Value) -> Option<Value> {
    let name = opt["Name"].as_str()?;
    if !option_name(name) {
        return None;
    }
    let password = opt["IsPassword"] == true || PASSWORD.is_match(name);
    let boolean = opt["Type"] == "bool" || opt["Default"].is_boolean();
    let mut row =
        json!({"name":name,"input":if password{"password"}else if boolean{"boolean"}else{"text"}});
    for (from, to) in [
        ("Help", "help"),
        ("Required", "required"),
        ("Advanced", "advanced"),
        ("Provider", "provider"),
    ] {
        if opt[from] == true || !text(&opt[from]).is_empty() {
            row[to] = opt[from].clone();
        }
    }
    if password || opt["Sensitive"] == true || matches!(name, "headers" | "upstreams") {
        row["sensitive"] = json!(true);
        return Some(row);
    }
    let default = if opt["Default"].is_boolean() || !opt["DefaultStr"].is_string() {
        &opt["Default"]
    } else {
        &opt["DefaultStr"]
    };
    if default.is_boolean() || default.is_string() || default.is_number() {
        row["defaultValue"] = default.clone();
    }
    if opt["Exclusive"] == true && !boolean && opt["Examples"].is_array() {
        row["choices"] = Value::Array(
            list(&opt["Examples"])
                .iter()
                .filter(|v| v["Value"].is_string() && v["Help"].is_string())
                .map(|v| json!({"value":v["Value"],"help":v["Help"],"provider":v["Provider"]}))
                .collect(),
        );
    }
    Some(row)
}
pub(super) async fn catalog(client: &Client) -> Reply<Vec<Value>> {
    let raw = client.call("config/providers", json!({})).await?;
    let mut providers = vec![];
    for provider in array(&raw["providers"])? {
        let name = string(&provider["Name"])?;
        let options = list(&provider["Options"])
            .iter()
            .filter_map(spec)
            .collect::<Vec<_>>();
        let oauth = options.iter().any(|o| o["name"] == "token");
        providers.push(json!({"name":name,"prefix":provider["Prefix"],"description":provider["Description"],"options":options,"popular":POPULAR.contains(&name),"isOAuth":oauth,"isCrypt":name=="crypt"}));
    }
    providers.sort_by_cached_key(|p| {
        let name = text(&p["name"]);
        (
            POPULAR
                .iter()
                .position(|v| v == &name)
                .unwrap_or(POPULAR.len()),
            name.to_owned(),
        )
    });
    Ok(providers)
}
pub(super) fn find(catalog: Vec<Value>, kind: &Value) -> Reply {
    catalog
        .into_iter()
        .find(|p| p["name"] == *kind)
        .ok_or_else(|| "Unknown rclone provider.".to_string())
}
pub(super) fn editor(mut provider: Value, config: &Value, windows: bool) -> Reply {
    let mut values = json!({});
    for opt in provider["options"]
        .as_array_mut()
        .ok_or("Invalid provider options.")?
    {
        let name = string(&opt["name"])?;
        if opt["sensitive"] == true {
            continue;
        }
        let Some(value) = config[name].as_str() else {
            continue;
        };
        let private = reqwest::Url::parse(value).is_ok_and(|url| {
            !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
        });
        if private
            || name == "remote" && !value.is_empty() && paths::describe(value, windows).2.is_none()
        {
            opt["sensitive"] = json!(true);
            if let Some(map) = opt.as_object_mut() {
                map.remove("choices");
                map.remove("defaultValue");
            }
        } else {
            values[name] = json!(value);
        }
    }
    Ok(json!({"providers":[provider],"values":values}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn secrets_never_projected() {
        let options = [
            "token",
            "headers",
            "private_key",
            "client_secret",
            "remote",
            "url",
        ]
        .map(|name| spec(&json!({"Name":name,"Default":"private"})).unwrap());
        let data=editor(json!({"options":options}),&json!({"token":"private","headers":"private","private_key":"private","client_secret":"private","remote":"drive,token=private:","url":"https://site.test/?k=private"}),false).unwrap();
        assert_eq!(data["values"], json!({}));
        assert!(
            list(&data["providers"][0]["options"])
                .iter()
                .all(|v| v["sensitive"] == true && v.get("defaultValue").is_none())
        );
    }
}
