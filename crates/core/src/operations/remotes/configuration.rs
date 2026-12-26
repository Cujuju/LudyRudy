use super::*;

impl Operations {
    pub(super) async fn write_remote(
        &mut self,
        name: &str,
        draft: &Value,
        remotes: &Value,
        creating: bool,
    ) -> Reply {
        let kind = &draft["type"];
        if creating {
            providers::find(providers::catalog(&self.client).await?, kind)?;
        }
        let mut params = parameters(&draft["parameters"])?;
        if let Some(session) = draft.get("authSessionId").filter(|v| !v.is_null()) {
            if self.demo {
                return Err("Authorization is unavailable in demo mode.".into());
            }
            let auth_config = self.authorize(draft, !creating).await?;
            params["token"] = json!(crate::auth::token(
                string(session)?,
                &self.client,
                &auth_config
            )?);
        }
        let mut opt = json!({"obscure":true,"nonInteractive":true});
        if let Some(template) = draft["template"].as_str() {
            paths::remote(&draft["template"], self.windows())?;
            let mut saved = self
                .client
                .call("config/get", json!({"name":template}))
                .await?;
            if !creating || kind != "crypt" || saved["type"] != "crypt" {
                return Err("The template vault is unavailable.".into());
            }
            saved
                .as_object_mut()
                .ok_or("Invalid template.")?
                .remove("type");
            for key in ["password", "password2"] {
                if !text(&params[key]).is_empty() {
                    let obscured = self
                        .client
                        .call("core/obscure", json!({"clear":params[key]}))
                        .await?;
                    params[key] = json!(string(&obscured["obscured"])?);
                }
            }
            merge(&mut saved, &params)?;
            params = saved;
            if text(&params["password"]).is_empty() {
                return Err("Enter a vault password. The template has no saved password.".into());
            }
            opt = json!({"noObscure":true,"nonInteractive":true});
        }
        if kind == "crypt" && (creating || params.get("remote").is_some()) {
            let (target, path) = string(&params["remote"])?
                .split_once(':')
                .ok_or("Invalid vault target.")?;
            if !paths::valid(target, self.windows()) {
                return Err("Invalid rclone remote name.".into());
            }
            let path = paths::relative(path, true, true)?;
            if self.features(remotes, target, &path, Some(name)).await?["requiresBucket"] == true {
                return Err("Choose a bucket or share subfolder for this storage remote.".into());
            }
            params["remote"] = json!(format!("{target}:{path}"));
        }
        let mut request = json!({"name":name,"parameters":params,"opt":opt});
        if creating {
            request["type"] = kind.clone();
        }
        self.verify().await?;
        self.prompts.remove(name);
        self.refreshed = None;
        let response = self
            .client
            .call(
                if creating {
                    "config/create"
                } else {
                    "config/update"
                },
                request,
            )
            .await?;
        self.config_result(name, kind, response).await
    }
    async fn config_result(&mut self, name: &str, kind: &Value, response: Value) -> Reply {
        if response.get("Error").is_some_and(|v| v != "") {
            return Ok(incomplete("rclone reported a configuration error."));
        }
        let option = &response["Option"];
        let state = text(&response["State"]);
        if state.is_empty() && option.is_null() {
            return Ok(json!({"state":"complete"}));
        }
        let unsupported =
            incomplete("rclone requested a configuration step that LudyRudy cannot display.");
        if state.is_empty()
            || option["Sensitive"] == true
            || option["IsPassword"] == true
            || option["Type"] != "bool" && !option["Default"].is_boolean()
        {
            return Ok(unsupported);
        }
        let question = match text(&option["Name"]) {
            "config_shared_client_id" => "shared-client",
            "config_refresh_token" => "refresh-token",
            "config_change_team_drive" => "shared-drive",
            _ => return Ok(unsupported),
        };
        let config = self
            .client
            .call("config/get", json!({"name":name}))
            .await
            .unwrap_or_default();
        if config["type"] != *kind || self.verify().await.is_err() {
            return Ok(incomplete("The configuration step could not be resumed."));
        }
        let view = json!({"state":"pending","id":id(),"question":question});
        self.prompts.insert(
            name.to_owned(),
            Prompt {
                view: view.clone(),
                state: state.to_owned(),
                kind: kind.clone(),
                fingerprint: fingerprint(&config),
            },
        );
        Ok(view)
    }
    pub(super) async fn resume(&mut self, id: &Value, answer: &Value) -> Reply {
        let Some((name, prompt)) = self.prompts.iter().find(|(_, p)| p.view["id"] == *id) else {
            return Ok(incomplete("This configuration step expired."));
        };
        if answer.as_bool() != Some(prompt.view["question"] == "shared-client") {
            return Err("Invalid configuration answer.".into());
        }
        let name = name.clone();
        let current = self
            .prompts
            .remove(&name)
            .ok_or("Configuration step expired.")?;
        let config = self.client.call("config/get", json!({"name":name})).await?;
        if fingerprint(&config) != current.fingerprint || self.verify().await.is_err() {
            return Ok(incomplete(
                "The remote changed while configuration was paused.",
            ));
        }
        self.refreshed = None;
        let result=self.client.call("config/update",json!({"name":name,"parameters":{},"opt":{"obscure":true,"nonInteractive":true,"continue":true,"state":current.state,"result":answer.to_string()}})).await?;
        self.config_result(&name, &current.kind, result).await
    }
}
