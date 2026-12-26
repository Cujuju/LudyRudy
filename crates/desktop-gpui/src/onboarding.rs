use super::*;
use crate::storage::controls::{bold, text};

impl Desktop {
    pub(crate) fn setup_guide(&self, cx: &mut Context<Self>) -> Option<Div> {
        let t = self.theme;
        let running = self.data["daemon"]["state"] == "running";
        let remotes = list(&self.data["remotes"]);
        let mounted = !list(&self.data["mounts"]).is_empty()
            || !list(&self.data["settings"]["mounts"]).is_empty();
        let missing = self.data["daemon"]["mode"] == "managed"
            && self.data["prereqs"]["rcloneInstalled"] == false;
        if !self.data["stale"]["remotes"].is_null()
            || (!running && !missing)
            || (!remotes.is_empty() && (mounted || self.view["guideDismissed"] == true))
        {
            return None;
        }
        let step = |done: bool, label: &'static str, detail: String| {
            row()
                .min_h(px(36.))
                .child(icon(
                    if done { "check" } else { "circle" },
                    16.,
                    if done { t.green } else { t.accent_light },
                ))
                .child(
                    col()
                        .flex_1()
                        .gap_0()
                        .child(bold(label))
                        .child(self.muted(detail)),
                )
        };
        let remote = remotes
            .first()
            .map(|r| text(&r["name"]))
            .unwrap_or_default();
        let available = storage::mount_type_available(&self.data, "")
            || storage::mount_type_available(&self.data, "nfsmount");
        Some(self.card().p_4().gap_3().flex_none()
            .child(row().justify_between().child(bold("Get started with LudyRudy").text_size(px(15.)))
                .when(!remotes.is_empty(),|h|h.child(self.button("dismiss-guide","Dismiss",false,cx,|s,_|s.view["guideDismissed"]=json!(true)))))
            .child(step(running,"rclone engine",if running{format!("rclone {} is running in the background.",string(&self.data["daemon"]["version"]))}else{"Install rclone or choose a custom binary in Settings → Daemon & Security.".into()})
                .when(!running,|d|d.child(self.button("setup-settings","Open settings",false,cx,|s,cx|{s.section="Daemon & Security";s.navigate("Settings",cx)}))))
            .child(step(!remotes.is_empty(),"Connect a cloud remote",if remotes.is_empty(){"Link Google Drive, S3, Dropbox, SFTP, or any rclone storage provider.".into()}else{format!("{} configured",remotes.len())})
                .when(running&&remotes.is_empty(),|d|d.child(self.button("setup-remote","Add remote",true,cx,|s,cx|s.open_remote(Value::Null,cx)))))
            .child(step(mounted,"Mount a drive or browse files","Create a mount profile to access your remote as a local drive, or open the file browser.".into())
                .when(available&&!remote.is_empty(),|d|d.child(self.button("setup-drive","New mount",true,cx,move|s,cx|s.open_mount(&remote,Value::Null,cx))))
                .when(!remotes.is_empty(),|d|d.child(self.button("setup-browser","Open browser",false,cx,|s,cx|s.navigate("Browser",cx))))))
    }

    pub(crate) fn prerequisites(&self, cx: &mut Context<Self>) -> Option<Div> {
        let p = &self.data["prereqs"];
        let backend = &p["mountBackend"];
        let missing = p["rcloneInstalled"] == false && self.data["daemon"]["mode"] == "managed";
        let needs_mount =
            backend["available"] == false && !storage::mount_type_available(&self.data, "nfsmount");
        if p.is_null() || (!needs_mount && !missing && p["platform"] == "win32") {
            return None;
        }
        let url = text(&backend["installUrl"]);
        let name = text(&backend["name"]);
        Some(
            row()
                .flex_none()
                .rounded_md()
                .p_3()
                .bg(self.theme.sunken)
                .child(
                    col()
                        .flex_1()
                        .gap_0()
                        .child(bold(if missing || needs_mount {
                            "Local setup"
                        } else {
                            "Local prerequisites ready"
                        }))
                        .child(self.muted(format!(
                            "{}{}",
                            if missing {
                                "rclone binary missing. "
                            } else {
                                ""
                            },
                            string(&backend["details"])
                        ))),
                )
                .when(needs_mount && !url.is_empty(), |r| {
                    r.child(self.button(
                        "install-fuse",
                        format!("Install {name}"),
                        false,
                        cx,
                        move |_, cx| cx.open_url(&url),
                    ))
                })
                .when(missing || needs_mount, |r| {
                    r.child(
                        self.button("prereqs-settings", "Settings", false, cx, |s, cx| {
                            s.section = "Daemon & Security";
                            s.navigate("Settings", cx)
                        }),
                    )
                }),
        )
    }
}
