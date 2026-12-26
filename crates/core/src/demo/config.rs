use super::*;
use sha2::{Digest, Sha256};

fn prompt(config: &Value, opt: &Value, passed: bool) -> Value {
    let question =
        |state: &str, name: &str| json!({"State":state,"Option":{"Name":name,"Type":"bool"}});
    if config["type"] != "drive" {
        return json!({});
    }
    if opt["continue"] != true && text(&config["client_id"]).is_empty() {
        return question("client_id_warning", "config_shared_client_id");
    }
    if passed || opt["state"] == "*oauth-confirm,teamdrive,oauth," && opt["result"] == "false" {
        return question("teamdrive_ok", "config_change_team_drive");
    }
    if opt["continue"] != true || opt["state"] == "client_id_warning" && opt["result"] == "true" {
        return if config["token"].is_string() {
            question("*oauth-confirm,teamdrive,oauth,", "config_refresh_token")
        } else {
            question("*oauth-islocal,teamdrive,oauth,", "config_is_local")
        };
    }
    if opt["state"] == "teamdrive_ok" && opt["result"] == "false" {
        json!({})
    } else {
        json!({"Error":"Unexpected demo continuation."})
    }
}
impl Demo {
    pub(super) fn config(&mut self, method: &str, p: &Value) -> Result<Value, String> {
        let name = text(&p["name"]);
        let mut config = self.data["remotes"][name].clone();
        if method == "config/create" {
            if !config.is_null()
                || !self.data["providers"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|v| v["Name"] == p["type"])
            {
                return Err("Invalid remote configuration.".into());
            }
            config = json!({"type":p["type"]});
        } else if config.is_null() {
            return Err("Unknown remote.".into());
        }
        if method == "config/delete" {
            self.data["remotes"].as_object_mut().unwrap().remove(name);
            self.order.retain(|remote| remote != name);
            self.files.delete(name);
            return Ok(json!({}));
        }
        let params = p["parameters"].as_object().ok_or("Invalid parameters.")?;
        for (key, value) in params {
            let raw = value
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| value.to_string());
            let sensitive = matches!(
                key.as_str(),
                "password" | "password2" | "pass" | "token" | "client_secret"
            );
            config[key] = if sensitive && p["opt"]["noObscure"] != true {
                json!(format!("{:x}", Sha256::digest(raw)))
            } else {
                json!(raw)
            };
        }
        if method == "config/create" {
            self.order.push(name.to_owned());
            self.files.create(name);
        }
        let response = prompt(&config, &p["opt"], params.contains_key("token"));
        self.data["remotes"][name] = config;
        Ok(response)
    }
}
