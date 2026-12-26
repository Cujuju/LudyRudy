use super::*;

fn matches_variant(filter: &str, variant: &str) -> bool {
    if filter.is_empty() || variant.is_empty() {
        return true;
    }
    let inverted = filter.starts_with('!');
    filter
        .trim_start_matches('!')
        .split(',')
        .any(|item| item == variant)
        != inverted
}
fn normalized(value: &Value, opt: &Value) -> String {
    let raw = text(if value.is_null() {
        &opt["defaultValue"]
    } else {
        value
    });
    if opt["input"] == "boolean" {
        matches!(raw.to_ascii_lowercase().as_str(), "1" | "t" | "true").to_string()
    } else {
        raw
    }
}
impl Desktop {
    pub(crate) fn open_remote(&mut self, remote: Value, cx: &mut Context<Self>) {
        let editing = !remote.is_null();
        let record = if editing {
            json!({"name":remote["name"],"type":remote["type"]})
        } else {
            json!({})
        };
        self.edit_panel(
            if editing {
                "updateRemote"
            } else {
                "createRemote"
            },
            record.clone(),
        );
        self.view["advanced"] = json!(false);
        self.view["catalog"] = json!(false);
        self.invoke(
            "remoteEditor",
            if editing { json!([record]) } else { json!([]) },
            cx,
        );
    }
    fn selected_provider(&self) -> &Value {
        list(&self.answer("remoteEditor")["providers"])
            .iter()
            .find(|p| p["name"] == self.value("type"))
            .unwrap_or(&Value::Null)
    }
    pub(super) fn select_provider(&mut self, kind: &str) {
        self.fields.retain(|k, _| !k.starts_with("param."));
        self.fields.insert("type".into(), kind.into());
        self.view["catalog"] = json!(false);
        self.view["dropdown"] = Value::Null;
        let editor = self.answer("remoteEditor");
        let pairs: Vec<_> = list(&self.selected_provider()["options"])
            .iter()
            .filter(|o| o["name"] != "token")
            .map(|o| {
                let key = string(&o["name"]);
                (
                    format!("param.{key}"),
                    normalized(&editor["values"][key], o),
                )
            })
            .collect();
        self.fields.extend(pairs);
    }
    fn visible_options(&self) -> impl Iterator<Item = &Value> {
        let variant = self.value("param.provider");
        list(&self.selected_provider()["options"])
            .iter()
            .filter(move |o| {
                o["name"] != "token" && matches_variant(string(&o["provider"]), variant)
            })
    }
    pub(super) fn remote_parameters(&self) -> Value {
        let mut params = json!({});
        for option in self.visible_options() {
            let name = string(&option["name"]);
            let value = self.value(&format!("param.{name}"));
            let initial = normalized(&self.answer("remoteEditor")["values"][name], option);
            if value == initial || value.is_empty() && option["sensitive"] == true {
                continue;
            }
            params[name] = if option["input"] == "boolean" {
                json!(value == "true")
            } else {
                json!(value)
            };
        }
        params
    }
    fn submit_remote(&mut self, cx: &mut Context<Self>) {
        let editing = self.panel == Some("updateRemote");
        if self.selected_provider().is_null() {
            self.error = Some("Choose a storage provider.".into());
            return;
        }
        let invalid = self.visible_options().find_map(|option| {
            let name = string(&option["name"]);
            (!editing
                && option["required"] == true
                && self.value(&format!("param.{name}")).is_empty())
            .then(|| format!("{name} is required."))
        });
        if let Some(message) = invalid {
            self.error = Some(message);
            return;
        }
        let auth = &self.view["auth"];
        let mut draft = json!({"name":self.value("name"),"type":self.value("type"),"parameters":self.remote_parameters()});
        if auth["state"] == "completed" {
            draft["authSessionId"] = auth["id"].clone();
        } else if matches!(string(&auth["state"]), "starting" | "awaiting")
            || !editing && self.selected_provider()["isOAuth"] == true
        {
            self.error = Some("Authorize your account before saving.".into());
            return;
        }
        self.invoke(
            if editing {
                "updateRemote"
            } else {
                "createRemote"
            },
            json!([draft]),
            cx,
        );
    }
    fn provider_picker(&self, cx: &mut Context<Self>) -> Div {
        let all = self.view["catalog"] == true;
        let providers = list(&self.answer("remoteEditor")["providers"]);
        let mut picker = col().gap_2().child("Provider");
        if self.pending.contains("remoteEditor") {
            return picker.child(self.muted("Loading providers…"));
        }
        if providers.is_empty() {
            return picker.child(self.command(
                "retry-providers",
                "Retry loading providers",
                "remoteEditor",
                json!([]),
                cx,
            ));
        }
        if all {
            picker = picker.child(self.field("providerSearch", "Search providers", false, cx));
        }
        let query = self.value("providerSearch").to_lowercase();
        let mut buttons = row().flex_wrap();
        for item in providers {
            let kind = text(&item["name"]);
            let name = provider_name(&kind).to_owned();
            let selected = self.value("type") == kind;
            if !all && item["popular"] != true && !selected {
                continue;
            }
            if all
                && !format!("{name} {kind} {}", string(&item["description"]))
                    .to_lowercase()
                    .contains(&query)
            {
                continue;
            }
            let logo = self.logo(&kind, 16.);
            buttons = buttons.child(
                self.button(
                    format!("provider-{kind}"),
                    name,
                    selected,
                    cx,
                    move |s, _| {
                        if s.value("type") != kind {
                            s.select_provider(&kind);
                        }
                    },
                )
                .child(logo),
            );
        }
        picker.child(buttons.child(self.button(
            "catalog",
            if all { "Show popular" } else { "More…" },
            false,
            cx,
            move |s, _| s.view["catalog"] = json!(!all),
        )))
    }
    fn provider_option(&self, o: &Value, cx: &mut Context<Self>) -> Div {
        let name = string(&o["name"]);
        let key = format!("param.{name}");
        let variant = self.value("param.provider");
        let choices: Vec<_> = list(&o["choices"])
            .iter()
            .filter(|c| matches_variant(string(&c["provider"]), variant))
            .map(|c| {
                let value = text(&c["value"]);
                let help = string(&c["help"]).lines().next().unwrap_or_default();
                let label = if help.is_empty() {
                    value.clone()
                } else {
                    format!("{value} / {help}")
                };
                (value, label)
            })
            .collect();
        let mut option = if o["input"] == "boolean" {
            self.switch(key, name.to_owned(), cx)
        } else if !choices.is_empty() {
            self.dropdown(&key, name, choices, cx)
        } else {
            let hint = if self.panel == Some("updateRemote") && o["sensitive"] == true {
                "Leave blank to keep the saved value"
            } else {
                ""
            };
            col().gap_1().child(name.to_owned()).child(self.field(
                &key,
                hint,
                o["input"] == "password" || o["sensitive"] == true,
                cx,
            ))
        };
        if let Some(help) = string(&o["help"])
            .split("\n\n")
            .next()
            .filter(|s| !s.is_empty())
        {
            option = option.child(self.muted(help.to_owned()));
        }
        option
    }
    pub(crate) fn remote_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        let editing = self.panel == Some("updateRemote");
        let title = if editing { "Edit remote" } else { "Add remote" };
        if !self.view["configStep"].is_null() {
            return self.remote_step(title, cx);
        }
        let mut form = col().child(self.muted("Configure a storage provider for rclone."));
        if editing {
            form = form
                .child(self.property("Remote name", self.value("name").to_owned()))
                .child(self.property("Provider", provider_name(self.value("type")).to_owned()));
        } else {
            form = form
                .child(self.labeled("name", "Remote name", "", cx))
                .child(self.provider_picker(cx));
        }
        if self.selected_provider()["isOAuth"] == true {
            form = form.child(self.authorization(cx));
        }
        let (advanced, basic): (Vec<_>, Vec<_>) = self
            .visible_options()
            .partition(|o| o["advanced"] == true && o["required"] != true);
        let endpoint = ["user", "host", "port"].iter().all(|k| {
            basic
                .iter()
                .any(|o| o["name"] == *k && o["input"] == "text" && list(&o["choices"]).is_empty())
        });
        if endpoint {
            let mut address = row().items_end();
            for (name, label) in [("user", "User"), ("host", "Host"), ("port", "Port")] {
                if name != "user" {
                    address = address.child(if name == "host" { "@" } else { ":" });
                }
                let field = self.labeled(&format!("param.{name}"), label, "", cx);
                address = address.child(if name == "port" {
                    field.w(px(72.))
                } else {
                    field.flex_1()
                });
            }
            form = form.child(address);
        }
        for option in basic {
            if endpoint && matches!(string(&option["name"]), "user" | "host" | "port") {
                continue;
            }
            form = form.child(self.provider_option(option, cx));
        }
        if !advanced.is_empty() {
            let expanded = self.view["advanced"] == true;
            form = form.child(self.button(
                "advanced",
                "Advanced options",
                expanded,
                cx,
                move |s, _| s.view["advanced"] = json!(!expanded),
            ));
            if expanded {
                for o in advanced {
                    form = form.child(self.provider_option(o, cx));
                }
            }
        }
        self.editor(
            title,
            form,
            if editing { "Save remote" } else { "Add remote" },
            cx,
            Self::submit_remote,
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_exclusion_filters() {
        assert!(matches_variant("!AWS,Minio", "Ceph"));
        assert!(!matches_variant("!AWS,Minio", "AWS"));
        assert!(matches_variant("AWS,Minio", "Minio"));
        assert!(matches_variant("AWS", ""));
    }
}
