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
        col().gap_1().child(label).child(
            row()
                .child(self.field(key, hint, true, cx))
                .child(self.button(
                    format!("generate-{key}"),
                    "Generate",
                    false,
                    cx,
                    move |s, cx| {
                        if !s.pending.contains("generateSecret") {
                            s.view["generatedField"] = json!(key);
                            s.invoke("generateSecret", json!([SECRET_BITS]), cx);
                        }
                    },
                ))
                .child(
                    self.button(format!("copy-{key}"), "Copy", false, cx, move |s, cx| {
                        if !s.value(key).is_empty() {
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(
                                s.value(key).to_owned(),
                            ));
                        }
                    }),
                ),
        )
    }
    pub(crate) fn crypt_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        let title = "Wrap with encryption";
        if !self.view["configStep"].is_null() {
            return self.remote_step(title, cx);
        }
        let mut form = col().child(self.muted("Create a vault backed by an existing remote."));
        let templates: Vec<_> = list(&self.data["remotes"])
            .iter()
            .filter(|r| r["isCrypt"] == true && r["source"] == "file")
            .collect();
        if !templates.is_empty() {
            let mut choices = row().flex_wrap().child(self.button(
                "scratch",
                "Start from scratch",
                self.value("template").is_empty(),
                cx,
                |s, _| s.open_vault("", &Value::Null),
            ));
            for template in templates {
                let name = text(&template["name"]);
                let remote = template.clone();
                choices = choices.child(self.button(
                    format!("template-{name}"),
                    name.clone(),
                    self.value("template") == name,
                    cx,
                    move |s, _| s.open_vault("", &remote),
                ));
            }
            form = form.child("Template vault").child(choices);
        }
        form=form.child(self.remote_select("targetRemote","Storage remote",cx))
            .child(self.remote_path("targetRemote","targetPath","Storage subfolder",cx)).child(self.labeled("name","Vault name","",cx))
            .child(self.vault_secret("password","Vault password",cx)).child(self.vault_secret("salt","Salt (optional)",cx))
            .child(self.muted(if self.value("template").is_empty(){"Save the password and any salt somewhere safe. You’ll need them to recover the vault."}
                else{"Leave password and salt blank to reuse the template credentials. Files encrypted with the original credentials need those same credentials to open."}))
            .child(row().justify_between().child("Filename encryption").child(self.choices("filenameEncryption",&["standard","obfuscate","off"],cx)))
            .child(self.switch("directoryNameEncryption","Encrypt directory names",cx)).child(self.switch("mount","Also create mount profile",cx));
        self.editor(title,form,"Create vault",cx,|s,cx|{
            let mut draft=json!({"name":s.value("name"),"targetRemote":s.value("targetRemote"),"targetPath":s.value("targetPath"),
            "password":s.value("password"),"salt":s.value("salt"),"filenameEncryption":s.value("filenameEncryption"),
            "directoryNameEncryption":s.value("directoryNameEncryption")=="true"});
            if !s.value("template").is_empty(){draft["template"]=json!(s.value("template"));}
            s.invoke("createCryptRemote",json!([draft]),cx);
        })
    }
}
