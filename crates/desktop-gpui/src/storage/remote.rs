use super::*;
use ludyrudy_core::operations::valid_remote_name;

pub(crate) const CATALOG_FILTER: &str = "providerSearch";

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
        self.fields.remove(CATALOG_FILTER);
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
    /// Why the typed name can't be used for a new remote. Matches the engine's check.
    pub(super) fn remote_name_problem(&self) -> Option<&'static str> {
        let name = self.value("name");
        let windows = self.data["daemon"]["hostPlatform"] == "win32";
        if !valid_remote_name(name, false) {
            Some(
                "Use letters, numbers, spaces and _ - . + @. Don’t start with - or a space, or end with a space.",
            )
        } else if !valid_remote_name(name, windows) {
            Some("A single letter is reserved for Windows drives.")
        } else if list(&self.data["remotes"])
            .iter()
            .any(|r| r["name"] == name)
        {
            Some("A remote with that name already exists.")
        } else {
            None
        }
    }
    pub(super) fn remote_name(&self, label: &'static str, cx: &mut Context<Self>) -> Div {
        let problem = self
            .remote_name_problem()
            .filter(|_| !self.value("name").is_empty());
        self.labeled("name", label, "", cx)
            .when_some(problem, |d, problem| {
                d.child(self.hint(problem).text_color(self.theme.red_light))
            })
    }
    fn auth_active(&self) -> bool {
        matches!(
            string(&self.view["auth"]["state"]),
            "starting" | "awaiting" | "completed"
        )
    }
    fn provider_button(&self, kind: &str, cx: &mut Context<Self>) -> Stateful<Div> {
        let t = self.theme;
        let selected = self.value("type") == kind;
        let label = provider_name(kind).to_owned();
        let choice = kind.to_owned();
        self.button_when(
            !self.auth_active(),
            format!("provider-{kind}"),
            "",
            false,
            cx,
            move |s, _| {
                if s.value("type") != choice {
                    s.select_provider(&choice);
                }
            },
        )
        .aria_label(label.clone())
        .aria_toggled(selected.into())
        .when(selected, |d| {
            d.bg(t.accent.opacity(0.14))
                .border_color(t.accent.opacity(0.52))
                .text_color(t.accent_light)
                .font_weight(FontWeight::SEMIBOLD)
        })
        .child(self.logo(kind, 14.))
        .child(label)
    }
    fn provider_picker(&self, cx: &mut Context<Self>) -> Div {
        let picker = self.form_field("Provider");
        if self.pending.contains("remoteEditor") {
            return picker.child(self.secondary("Loading providers…").px_4().py_3());
        }
        let providers = list(&self.answer("remoteEditor")["providers"]);
        if providers.is_empty() {
            return picker.child(
                self.command(
                    "retry-providers",
                    "Retry loading providers",
                    "remoteEditor",
                    json!([]),
                    cx,
                )
                .self_start(),
            );
        }
        let shown = providers
            .iter()
            .filter(|p| p["popular"] == true || p["name"] == self.value("type"));
        picker.child(
            row()
                .flex_wrap()
                .gap_1()
                .children(shown.map(|p| self.provider_button(string(&p["name"]), cx)))
                .child(self.button_when(
                    !self.auth_active(),
                    "catalog",
                    "More…",
                    false,
                    cx,
                    |s, _| s.view["catalog"] = json!(true),
                )),
        )
    }
    /// Every provider rclone supports, in a searchable modal over the drawer.
    pub(crate) fn provider_catalog(&self, cx: &mut Context<Self>) -> AnyElement {
        const SIZE: gpui::Size<f32> = gpui::Size {
            width: 480.,
            height: 620.,
        };
        let t = self.theme;
        let mut providers: Vec<_> = list(&self.answer("remoteEditor")["providers"])
            .iter()
            .collect();
        let total = providers.len();
        providers.sort_by_cached_key(|p| provider_name(string(&p["name"])).to_lowercase());
        let query = self.value(CATALOG_FILTER).trim().to_lowercase();
        providers.retain(|p| {
            [
                provider_name(string(&p["name"])),
                string(&p["name"]),
                string(&p["description"]),
            ]
            .iter()
            .any(|text| text.to_lowercase().contains(&query))
        });
        let empty = providers.is_empty();
        let rows = providers.into_iter().map(|p| {
            let kind = string(&p["name"]);
            let name = provider_name(kind);
            let help = string(&p["description"]);
            let selected = self.value("type") == kind;
            let choice = kind.to_owned();
            self.pressable(
                format!("catalog-{kind}"),
                name.to_owned().into(),
                t.inner_focus_ring(),
                cx,
                move |s, _| {
                    if s.value("type") == choice {
                        s.view["catalog"] = json!(false);
                    } else {
                        s.select_provider(&choice);
                    }
                },
            )
            .aria_toggled(selected.into())
            .justify_start()
            .px(px(10.))
            .py(px(6.))
            .rounded(px(4.))
            .border_color(t.accent.opacity(if selected { 0.52 } else { 0. }))
            .bg(t.accent.opacity(if selected { 0.14 } else { 0. }))
            .hover(move |d| d.bg(t.hover))
            .child(self.logo(kind, 14.))
            .child(bold(name.to_owned()).min_h(px(LINE)).flex_none())
            .when(help.to_lowercase() != name.to_lowercase(), |d| {
                d.child(
                    self.secondary(help.to_owned())
                        .text_size(px(11.))
                        .min_w_0()
                        .truncate(),
                )
            })
        });
        let list = div()
            .id("provider-catalog")
            .flex()
            .flex_col()
            .min_h_0()
            .overflow_y_scroll()
            .p(px(6.))
            .gap(px(1.))
            .children(rows)
            .when(empty, |d| {
                d.child(self.secondary("No matching providers.").px_4().py_3())
            });
        let search = div()
            .flex()
            .flex_none()
            .px_3()
            .py_2()
            .border_b_1()
            .border_color(t.border)
            .child(
                self.field(CATALOG_FILTER, "Filter providers…", false, cx)
                    .aria_label("Filter providers"),
            );
        let heading = div()
            .child(panel_heading("All storage providers"))
            .child(self.secondary(format!("{total} providers available in rclone.")));
        self.modal(
            "All storage providers",
            "Close provider list",
            SIZE,
            heading,
            vec![search.into_any_element(), list.into_any_element()],
            cx,
        )
    }
    fn provider_option(&self, o: &Value, cx: &mut Context<Self>) -> Div {
        let name = string(&o["name"]);
        let key = format!("param.{name}");
        let variant = self.value("param.provider");
        let mut choices: Vec<_> = list(&o["choices"])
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
                Choice::new(value, label)
            })
            .collect();
        let hint = if self.panel == Some("updateRemote") && o["sensitive"] == true {
            "Leave blank to keep the saved value"
        } else {
            ""
        };
        let option = if o["input"] == "boolean" {
            col().child(self.switch(key, name.to_owned(), cx))
        } else if o["input"] == "password" {
            self.form_field(name.to_owned())
                .child(self.secret_group(&key, name, hint, cx))
        } else if !choices.is_empty() {
            let value = self.value(&key);
            if !value.is_empty() && !choices.iter().any(|c| c.value == value) {
                choices.insert(0, Choice::new(value, value));
            }
            if !choices.iter().any(|c| c.value.is_empty()) {
                choices.insert(0, Choice::new("", "Select an option"));
            }
            self.form_field(name.to_owned())
                .child(self.dropdown(&key, name, "", choices, cx))
        } else {
            self.form_field(name.to_owned()).child(
                self.field(&key, hint, o["sensitive"] == true, cx)
                    .aria_label(name.to_owned()),
            )
        };
        let help = string(&o["help"]).split("\n\n").next().unwrap_or_default();
        option.gap(px(6.)).when(!help.is_empty(), |d| {
            d.child(self.hint(help.to_owned()).text_color(self.theme.secondary))
        })
    }
    /// `user@host:port` on one line, for providers that take all three as plain text.
    fn endpoint_row(&self, cx: &mut Context<Self>) -> Div {
        const PORT_WIDTH: f32 = 72.;
        // The renderer's columns: User 1fr, Host 1.6fr.
        const HOST_SHARE: f32 = 1.6;
        let separator = |mark: &'static str| {
            row()
                .h(px(32.))
                .font_family(MONO)
                .text_color(self.theme.muted)
                .child(mark)
        };
        let part = |name: &str, label: &'static str, cx: &mut Context<Self>| {
            self.labeled(&format!("param.{name}"), label, "", cx)
        };
        let grow =
            |field: Div, share: f32| field.flex_grow(share).flex_shrink(1.).flex_basis(px(0.));
        row()
            .items_end()
            .gap(px(6.))
            .child(grow(part("user", "User", cx), 1.))
            .child(separator("@"))
            .child(grow(part("host", "Host", cx), HOST_SHARE))
            .child(separator(":"))
            .child(part("port", "Port", cx).w(px(PORT_WIDTH)).flex_none())
    }
    /// Mirrors the renderer's `cannotSave`: what must be settled before the form can be submitted.
    fn remote_ready(&self) -> bool {
        let editing = self.panel == Some("updateRemote");
        let provider = self.selected_provider();
        let state = string(&self.view["auth"]["state"]);
        !provider.is_null()
            && (editing || self.remote_name_problem().is_none())
            && !matches!(state, "starting" | "awaiting")
            && !self.pending.contains("startAuth")
            && (editing || provider["isOAuth"] != true || state == "completed")
            && (editing
                || !self.visible_options().any(|o| {
                    o["required"] == true
                        && !list(&o["choices"]).is_empty()
                        && self
                            .value(&format!("param.{}", string(&o["name"])))
                            .is_empty()
                }))
    }
    pub(crate) fn remote_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        const DESCRIPTION: &str = "Configure a storage provider for rclone.";
        let editing = self.panel == Some("updateRemote");
        let title = if editing { "Edit remote" } else { "Add remote" };
        if !self.view["configStep"].is_null() {
            return self.remote_step(title, DESCRIPTION, cx);
        }
        let mut form = if editing {
            let kind = self.value("type");
            col()
                .child(
                    self.form_field("Remote name")
                        .child(self.read_only(self.value("name"))),
                )
                .child(
                    row()
                        .text_color(self.theme.secondary)
                        .child(self.logo(kind, 16.))
                        .child(format!("Provider: {}", provider_name(kind))),
                )
        } else {
            col()
                .child(self.remote_name("Remote name", cx))
                .child(self.provider_picker(cx))
        };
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
            form = form.child(self.endpoint_row(cx));
        }
        for option in basic {
            if endpoint && matches!(string(&option["name"]), "user" | "host" | "port") {
                continue;
            }
            form = form.child(self.provider_option(option, cx));
        }
        if !advanced.is_empty() {
            form = form.child(self.disclosure("advanced", "Advanced options", cx, |cx| {
                col()
                    .pt_1()
                    .children(advanced.into_iter().map(|o| self.provider_option(o, cx)))
            }));
        }
        self.editor(
            title,
            DESCRIPTION,
            form,
            if editing { "Save remote" } else { "Add remote" },
            self.remote_ready(),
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
