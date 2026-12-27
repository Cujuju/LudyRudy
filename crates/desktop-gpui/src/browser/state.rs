use super::*;

impl Desktop {
    pub(crate) fn after_failed_invoke(&mut self, method: &str) {
        if matches!(
            method,
            "moveDirectory" | "moveFile" | "deleteFile" | "purge" | "uploadFiles"
        ) {
            self.stop_browser_reads();
            self.browser_state.invalidate();
        }
    }
    pub(super) fn stop_browser_reads(&mut self) {
        for key in ["browse", "prefetch"] {
            self.tasks.remove(key);
            self.pending.remove(key);
        }
    }
    pub(super) fn sync_browser_session(&mut self) {
        self.load_drive_tip();
        let daemon = &self.data["daemon"];
        let session = json!([
            daemon["sessionId"],
            daemon["configId"],
            self.data["remoteRevision"]
        ]);
        if self.browser_state.session != session {
            let columns = self.browser_state.listing.columns;
            let previous = &self.browser_state.session;
            let same_config = previous[1].is_string() && previous[1] == session[1];
            let previous_dir = same_config.then(|| self.browser_state.dir.clone());
            let scroll = std::mem::take(&mut self.browser_state.scroll);
            if !same_config && self.page == "Browser" {
                self.fields.remove("filter");
            }
            self.stop_browser_reads();
            self.browser_state = BrowserState {
                scope: profile::Viewport::scope(string(&session[1])),
                session,
                ..Default::default()
            };
            self.browser_state.listing.columns = columns;
            if let Some(previous_dir) = previous_dir.filter(Value::is_object) {
                self.browser_state.open_directory(
                    json!({"remote":previous_dir["remote"],"path":previous_dir["path"]}),
                );
                self.browser_state.scroll = scroll;
            }
            for key in ["browse", "quota", "completedTransfers"] {
                self.tasks.remove(key);
                self.pending.remove(key);
                self.results.remove(key);
            }
        }
    }
    pub(crate) fn prepare_views(&mut self, cx: &mut Context<Self>) {
        self.sync_browser_session();
        if self.page != "Browser" {
            self.tasks.remove("prefetch");
            if self.pending.contains("browse") {
                self.stop_browser_reads();
                self.browser_state.loaded = false;
            }
        }
        if self.data["daemon"]["state"] != "running" {
            return;
        }
        if self.page == "Browser" {
            self.restore_browser_location();
            let remotes = list(&self.data["remotes"]);
            if !remotes
                .iter()
                .any(|r| r["name"] == self.browser_state.dir["remote"])
            {
                if let Some(first) = remotes.first() {
                    self.change_dir(json!({"remote":first["name"],"path":""}));
                } else {
                    return;
                }
            }
            if !self.browser_state.loaded && !self.browser_state.dir.is_null() {
                self.reload_browser(cx);
            }
            if !self.fields.contains_key("filter") {
                self.fields
                    .insert("filter".into(), self.browser_state.filter.clone());
            }
            self.browser_state.filter = self.value("filter").to_owned();
            let query = self.browser_state.filter.to_lowercase();
            let listing = &mut self.browser_state.listing;
            if query != listing.query {
                self.browser_state.temporary_scroll = Default::default();
                listing.query = query;
                listing.selected = None;
                listing.show_folders = false;
                listing.page = 0;
                listing.rebuild();
            }
        }
        if self.page == "Transfers" && !self.data["stats"].is_null() {
            let stats = &self.data["stats"];
            let key = json!([stats["transfers"], stats["checks"], stats["errors"]]);
            if key != self.browser_state.history_key && !self.pending.contains("completedTransfers")
            {
                self.browser_state.history_key = key;
                self.invoke("completedTransfers", json!([]), cx);
            }
        }
        if self.page == "Storage" || self.page == "Browser" {
            let name = if self.page == "Browser" {
                text(&self.browser_state.dir["remote"])
            } else {
                self.selected_storage_name()
            };
            if !name.is_empty() && name != self.browser_state.quota_remote {
                self.browser_state.quota_remote = name.clone();
                self.results.remove("quota");
                self.tasks.remove("quota");
                self.pending.remove("quota");
                if let Some(cached) = self.browser_state.cache.quota(&name) {
                    self.results.insert("quota", cached);
                } else {
                    self.invoke("quota", json!([name]), cx);
                }
            }
        }
        self.prepare_auth(cx);
    }
    pub(crate) fn after_invoke(&mut self, method: &str, cx: &mut Context<Self>) {
        match method {
            "quota" => self
                .browser_state
                .remember_quota(self.answer("quota").clone()),
            "browse" => self
                .browser_state
                .remember_listing(self.results.remove("browse").unwrap_or_default()),
            "mkdir" | "moveDirectory" | "moveFile" | "deleteFile" | "purge" | "uploadFiles" => {
                if method == "uploadFiles" && self.resolve_upload() {
                    return;
                }
                if method == "mkdir" && self.view["record"]["picker"]["new"].is_string() {
                    let path = text(&self.view["record"]["picker"]["new"]);
                    self.picker_load(&path, cx);
                } else if self.panel == Some(method) {
                    self.dismiss();
                }
                self.stop_browser_reads();
                self.browser_state.invalidate();
            }
            "deleteJob" | "deleteRemote" | "deleteMountProfile" | "bindProfile" | "unmountAll"
            | "runJob" | "saveJob" | "saveMountProfile" | "bandwidthLimit" => {
                if self.panel == Some(method) {
                    self.dismiss();
                }
            }
            "resetStats" => self.browser_state.history_key = Value::Null,
            "generateSecret"
            | "remoteEditor"
            | "createRemote"
            | "updateRemote"
            | "createCryptRemote"
            | "continueRemoteConfig"
            | "startAuth"
            | "authStatus"
            | "cancelAuth" => self.remote_result(method, cx),
            _ => {}
        }
    }
    pub(crate) fn overlay(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let drawer = match self.panel? {
            "saveJob" => self.job_editor(cx),
            "uploadFiles" => self.upload_conflicts(cx),
            "saveMountProfile" => self.mount_editor(cx),
            "createCryptRemote" => self.crypt_editor(cx),
            "createRemote" | "updateRemote" => self.remote_editor(cx),
            method @ ("mkdir" | "moveFile" | "moveDirectory") => self.path_editor(method, cx),
            method @ ("deleteJob" | "deleteRemote" | "deleteMountProfile" | "bindProfile"
            | "runJob" | "unmountAll" | "deleteFile" | "purge") => self.confirmation(method, cx),
            _ => return None,
        };
        Some(drawer)
    }
    /// The modal above a drawer. Unlike the drawer, it covers the title bar.
    pub(crate) fn modal_overlay(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.panel?;
        if self.view["record"]["picker"].is_object() {
            Some(self.picker_dialog(cx))
        } else {
            (self.view["catalog"] == true).then(|| self.provider_catalog(cx))
        }
    }
}
