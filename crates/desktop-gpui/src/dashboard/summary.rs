use super::*;

#[derive(Default)]
struct Quota {
    pending: Option<Task<()>>,
    result: Option<Result<Value, String>>,
}

impl Quota {
    fn check(&mut self, app: &Desktop, name: &str, cx: &mut Context<Self>) {
        if self.pending.is_some() {
            return;
        }
        let engine = app.engine.clone();
        let session = app.data["daemon"]["sessionId"].clone();
        let windows = app.data["daemon"]["hostPlatform"] == "win32";
        let remote = json!(name);
        let work = tokio_bridge::spawn(cx, async move {
            crate::dispatch::remote_read(&engine, &session, async |client| {
                ludyrudy_core::operations::quota(&client, &remote, windows).await
            })
            .await
        });
        self.result = None;
        self.pending = Some(cx.spawn(async move |this, cx| {
            let result = work
                .await
                .map_err(|e| e.to_string())
                .and_then(|value| value)
                .map_err(|e| ludyrudy_core::log::redact(&e));
            let _ = this.update(cx, |s, cx| {
                s.pending = None;
                s.result = Some(result);
                cx.notify();
            });
        }));
        cx.notify();
    }
}

impl Desktop {
    fn quota_values(&self, name: &str, quota: &Value) -> Div {
        if let (Some(used), Some(total)) = (
            quota["used"].as_f64(),
            quota["total"].as_f64().filter(|v| *v > 0.),
        ) {
            col()
                .gap_1()
                .w_full()
                .child(
                    row()
                        .justify_between()
                        .text_color(self.theme.secondary)
                        .text_size(px(11.))
                        .child(format!("{} used", bytes(used)))
                        .child(format!("{} total", bytes(total))),
                )
                .child(self.bar(
                    format!("quota-progress-{name}"),
                    format!("{name} storage used"),
                    used,
                    total,
                ))
        } else {
            self.muted(
                quota["free"]
                    .as_f64()
                    .map(|n| format!("{} free", bytes(n)))
                    .unwrap_or_else(|| "Storage quota unavailable".to_owned()),
            )
        }
    }

    pub(super) fn storage_row(
        &self,
        remote: &Value,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Div {
        let t = self.theme;
        let name = text(&remote["name"]);
        let kind = string(&remote["type"]);
        // Same name can point to a different backend after reconnect or settings changes.
        let key = json!([
            "dashboard-quota",
            self.data["daemon"]["sessionId"],
            self.data["daemon"]["configId"],
            self.data["remoteRevision"],
            name
        ]);
        let state = window.use_keyed_state(key.to_string(), cx, |_, _| Quota::default());
        let quota = state.read(cx);
        let mut line = row()
            .flex_wrap()
            .flex_none()
            .text_size(px(12.))
            .line_height(px(18.))
            .px_4()
            .py_1()
            .child(self.logo(kind, 16.))
            .child(bold(name.clone()))
            .when(remote["isCrypt"] == true, |d| {
                d.child(self.chip("Encrypted".into(), true))
            });
        if let Some(target) = remote["config"]["remote"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            let kind = storage_provider(remote, list(&self.data["remotes"]));
            line = line.child(self.logo(kind, 14.));
            line = line.child(
                self.muted(target.to_owned())
                    .when(cfg!(windows), |d| d.font_family("Consolas")),
            );
        } else {
            line = line.child(self.muted(provider_name(kind).to_owned()));
        }
        if let Some(Ok(value)) = &quota.result {
            return line.child(self.quota_values(&name, value));
        }
        if quota.pending.is_some() {
            return line.child(self.muted("Loading…").ml_auto());
        }
        let error = quota
            .result
            .as_ref()
            .and_then(|r| r.as_ref().err())
            .cloned();
        line.child(
            div()
                .id(format!("quota-{name}"))
                .debug_selector(|| format!("quota-{name}"))
                .role(Role::Button)
                .aria_label(format!("Check quota for {name}"))
                .focusable()
                .tab_stop(true)
                .ml_auto()
                .cursor_pointer()
                .text_color(t.accent_light)
                .focus_visible(move |d| d.shadow(t.focus_ring()))
                .hover(|d| d.underline())
                .child("Check quota")
                .on_click(
                    cx.listener(move |s, _, _, cx| state.update(cx, |q, cx| q.check(s, &name, cx))),
                ),
        )
        .when_some(error, |d, e| {
            d.child(
                div()
                    .id(format!("quota-error-{}", string(&remote["name"])))
                    .w_full()
                    .role(Role::Alert)
                    .text_color(t.red_light)
                    .child(e),
            )
        })
    }

    pub(super) fn chip(&self, label: String, encrypted: bool) -> Div {
        let t = self.theme;
        div()
            .rounded_sm()
            .border_1()
            .border_color(t.border)
            .text_color(t.secondary)
            .bg(t.raised)
            .px_2()
            .py(px(2.))
            .text_size(px(11.))
            .line_height(px(16.5))
            .when(encrypted, |d| {
                d.bg(t.accent.opacity(0.14))
                    .border_color(t.accent.opacity(0.52))
                    .text_color(t.accent_light)
            })
            .child(label)
    }
}
