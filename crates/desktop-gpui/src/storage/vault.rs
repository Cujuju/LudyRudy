use super::*;

const SECRET_BITS: usize = 256;
impl Desktop {
    pub(crate) fn open_vault(&mut self, target: &str, template: &Value) {
        let first = list(&self.data["remotes"])
            .first()
            .map(|r| string(&r["name"]))
            .unwrap_or_default();
        let remote = template["targetRemote"]
            .as_str()
            .unwrap_or(if target.is_empty() { first } else { target });
        self.edit_panel(
            "createCryptRemote",
            json!({"targetRemote":remote,"template":template["name"],"targetPath":template["targetPath"],
          "filenameEncryption":template["filenameEncryption"].as_str().unwrap_or("standard"),
          "directoryNameEncryption":template["directoryNameEncryption"].as_bool().unwrap_or(true)}),
        );
    }
    fn vault_secret(&self, key: &'static str, label: &'static str, cx: &mut Context<Self>) -> Div {
        let hint = if self.value("template").is_empty() {
            ""
        } else {
            "Leave blank to reuse the saved value"
        };
        let generate = Addon::new(format!("generate-{key}"), format!("Generate {key}"))
            .text("Generate")
            .enabled(!self.pending.contains("generateSecret"));
        let copy = Addon::new(format!("copy-{key}"), format!("Copy {key}"))
            .icon("copy")
            .enabled(!self.value(key).is_empty());
        self.form_field(label).child(
            self.secret_group(key, label, hint, cx)
                .child(self.addon(generate, cx, move |s, cx| {
                    s.view["generatedField"] = json!(key);
                    s.invoke("generateSecret", json!([SECRET_BITS]), cx);
                }))
                .child(self.addon(copy, cx, move |s, cx| {
                    cx.write_clipboard(
                        gpui::ClipboardKind::Standard,
                        gpui::ClipboardItem::new_string(s.value(key).to_owned()),
                    );
                })),
        )
    }
    pub(crate) fn crypt_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        const TITLE: &str = "Wrap with encryption";
        const DESCRIPTION: &str = "Create a vault backed by an existing remote.";
        if !self.view["configStep"].is_null() {
            return self.remote_step(TITLE, DESCRIPTION, cx);
        }
        let remotes = list(&self.data["remotes"]);
        let from_template = !self.value("template").is_empty();
        let mut templates: Vec<_> = remotes
            .iter()
            .filter(|r| r["isCrypt"] == true && r["source"] == "file")
            .map(|r| {
                let name = string(&r["name"]);
                Choice::new(name, format!("{name} (encrypted)"))
            })
            .collect();
        let mut form = col();
        if !templates.is_empty() {
            templates.insert(0, Choice::new("", "Start from scratch"));
            form = form.child(self.form_field("Template vault").child(self.select(
                "template",
                "Template vault",
                self.value("template"),
                templates,
                cx,
                |s, name, _| {
                    let template = list(&s.data["remotes"])
                        .iter()
                        .find(|r| r["name"] == name)
                        .cloned()
                        .unwrap_or_default();
                    s.open_vault("", &template)
                },
            )));
        }
        let form = form
            .child(self.remote_select("targetRemote", "Storage remote", "Choose a remote", cx))
            .child(self.remote_path("targetRemote", "targetPath", "Storage subfolder", cx))
            .child(self.remote_name("Vault name", cx))
            .child(self.vault_secret("password", "Vault password", cx))
            .child(self.vault_secret("salt", "Salt (optional)", cx))
            .child(self.banner(
                if from_template {
                    "Leave password and salt blank to reuse the template credentials. Files encrypted with the original credentials need those same credentials to open."
                } else {
                    "Save the password and any salt somewhere safe. You’ll need them to recover the vault."
                },
                false,
            ))
            .child(
                row()
                    .justify_between()
                    .child("Filename encryption")
                    .child(self.choices(
                        "filenameEncryption",
                        &["standard", "obfuscate", "off"],
                        cx,
                    )),
            )
            .child(self.switch("directoryNameEncryption", "Encrypt directory names", cx))
            .child(self.switch("mount", "Also create mount profile", cx))
            .when(self.value("mount") == "true", |d| {
                d.child(self.secondary("Choose the local mount point after creating the vault."))
            });
        let target = self.value("targetRemote");
        let ready = remotes.iter().any(|r| r["name"] == target)
            && self.remote_name_problem().is_none()
            && !self.pending.contains("generateSecret");
        self.editor(
            TITLE,
            DESCRIPTION,
            form,
            "Create vault",
            ready,
            cx,
            |s, cx| {
                let mut draft =
                    json!({"directoryNameEncryption":s.value("directoryNameEncryption") == "true"});
                for key in [
                    "name",
                    "targetRemote",
                    "targetPath",
                    "password",
                    "salt",
                    "filenameEncryption",
                ] {
                    draft[key] = json!(s.value(key));
                }
                if !s.value("template").is_empty() {
                    draft["template"] = json!(s.value("template"));
                }
                s.invoke("createCryptRemote", json!([draft]), cx);
            },
        )
    }
}
