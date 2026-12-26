use super::*;

pub(crate) const INSPECTOR_WIDTH: f32 = 290.;
pub(crate) fn bold(label: impl Into<SharedString>) -> Div {
    div().font_weight(FontWeight::SEMIBOLD).child(label.into())
}
pub(crate) fn time(v: &Value, full: bool) -> String {
    chrono::DateTime::parse_from_rfc3339(string(v))
        .map(|dt| {
            dt.with_timezone(&chrono::Local)
                .format(if full {
                    crate::clock::date_time()
                } else {
                    "%b %-d, %Y"
                })
                .to_string()
        })
        .unwrap_or_else(|_| "—".into())
}
pub(crate) fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        _ => v.to_string(),
    }
}
pub(crate) fn size(v: &Value) -> String {
    v.as_f64()
        .filter(|n| *n >= 0.)
        .map(bytes)
        .unwrap_or_else(|| "—".into())
}
pub(crate) fn lines(v: &str) -> Vec<&str> {
    v.lines().map(str::trim).filter(|l| !l.is_empty()).collect()
}

impl Desktop {
    pub(crate) fn stack_inspector(&self) -> bool {
        const STACK_AT: f32 = 900.;
        let sidebar = if self.data["settings"]["general"]["sidebarCollapsed"] == true {
            67.
        } else {
            166.
        };
        self.width - sidebar <= STACK_AT
    }
    pub(crate) fn segments(&self) -> Div {
        row()
            .gap(px(2.))
            .h(px(32.))
            .p(px(2.))
            .bg(self.theme.sunken)
            .rounded(px(6.))
            .border_1()
            .border_color(self.theme.border)
    }
    pub(crate) fn segment(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        selected: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        self.button(id, label, false, cx, action)
            .h(px(26.))
            .px_2()
            .rounded(px(4.))
            .bg(t.accent.opacity(if selected { 0.14 } else { 0. }))
            .border_color(t.accent.opacity(if selected { 0.52 } else { 0. }))
            .text_color(if selected {
                t.accent_light
            } else {
                t.secondary
            })
    }
    pub(crate) fn muted(&self, label: impl Into<SharedString>) -> Div {
        div()
            .text_size(px(12.))
            .text_color(self.theme.secondary)
            .child(label.into())
    }
    pub(crate) fn property(&self, label: &'static str, value: impl Into<SharedString>) -> Div {
        row()
            .justify_between()
            .child(self.muted(label))
            .child(div().text_right().child(value.into()))
    }
    pub(crate) fn sidebar_details(&self, id: &'static str) -> Stateful<Div> {
        col()
            .id(id)
            .flex_none()
            .p_3()
            .bg(self.theme.sunken)
            .when(!self.stack_inspector(), |d| {
                d.w(px(INSPECTOR_WIDTH))
                    .h_full()
                    .overflow_y_scroll()
                    .border_l_1()
            })
            .when(self.stack_inspector(), |d| d.w_full().border_t_1())
            .border_color(self.theme.border)
    }
    pub(crate) fn value(&self, key: &str) -> &str {
        self.fields.get(key).map(String::as_str).unwrap_or_default()
    }
    pub(crate) fn answer(&self, key: &str) -> &Value {
        self.results.get(key).unwrap_or(&Value::Null)
    }
    pub(crate) fn edit_panel(&mut self, kind: &'static str, record: Value) {
        self.dismiss();
        self.panel = Some(kind);
        if let Some(defaults) = record.as_object() {
            for (key, value) in defaults {
                if value.is_string() || value.is_boolean() || value.is_number() {
                    self.fields.insert(key.clone(), text(value));
                }
            }
        }
        self.view["scope"] = self.data["daemon"]["sessionId"].clone();
        self.view["record"] = record;
        self.view["dropdown"] = Value::Null;
        self.view["configStep"] = Value::Null;
    }
    pub(crate) fn editor_session_valid(&mut self) -> bool {
        if self.view["scope"] != self.data["daemon"]["sessionId"] {
            self.error = Some("Daemon changed. Reopen this form before saving.".into());
            return false;
        }
        true
    }
    pub(crate) fn editor(
        &self,
        title: &str,
        body: Div,
        label: &'static str,
        cx: &mut Context<Self>,
        save: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> AnyElement {
        let footer = row()
            .justify_end()
            .child(self.button("discard", "Cancel", false, cx, |s, _| {
                if !s.panel.is_some_and(|p| s.pending.contains(p)) {
                    s.dismiss();
                }
            }))
            .child(self.button("submit", label, true, cx, move |s, cx| {
                if s.editor_session_valid() {
                    save(s, cx)
                }
            }));
        self.drawer(
            title,
            body.into_any_element(),
            footer.into_any_element(),
            cx,
        )
    }
    pub(crate) fn command(
        &self,
        id: impl Into<SharedString>,
        label: &'static str,
        method: &'static str,
        args: Value,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        self.button(id, label, false, cx, move |s, cx| {
            if !s.pending.contains(method) {
                s.invoke(method, args.clone(), cx);
            }
        })
        .when(self.pending.contains(method), |b| b.opacity(0.55))
    }
    pub(crate) fn confirm_action(
        &self,
        id: impl Into<SharedString>,
        label: &'static str,
        question: impl Into<String>,
        method: &'static str,
        args: Value,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let question = question.into();
        self.button(id, label, false, cx, move |s, _| {
            s.edit_panel(
                method,
                json!({"label":label,"question":question,"args":args}),
            );
        })
    }
    pub(crate) fn confirmation(&self, method: &'static str, cx: &mut Context<Self>) -> AnyElement {
        let record = &self.view["record"];
        let label = match method {
            "deleteFile" | "purge" | "deleteRemote" => "Delete",
            "deleteMountProfile" => "Delete profile",
            "deleteJob" => "Delete job",
            "runJob" => "Run now",
            "bindProfile" => "Bind to this configuration",
            "unmountAll" => "Unmount all",
            _ => "Confirm",
        };
        let args = record["args"].clone();
        self.editor(
            label,
            col().child(text(&record["question"])),
            label,
            cx,
            move |s, cx| s.invoke(method, args.clone(), cx),
        )
    }
    pub(crate) fn labeled(
        &self,
        key: &str,
        label: &'static str,
        hint: &str,
        cx: &mut Context<Self>,
    ) -> Div {
        col()
            .gap_1()
            .child(label)
            .child(self.field(key, hint, false, cx).aria_label(label))
    }
    pub(crate) fn switch(
        &self,
        key: impl Into<String>,
        label: impl Into<SharedString>,
        cx: &mut Context<Self>,
    ) -> Div {
        let key = key.into();
        let enabled = self.value(&key) == "true";
        row()
            .justify_between()
            .child(label.into())
            .child(self.button(
                format!("switch-{key}"),
                if enabled { "On" } else { "Off" },
                enabled,
                cx,
                move |s, _| {
                    s.fields.insert(key.clone(), (!enabled).to_string());
                },
            ))
    }
    pub(crate) fn choices(
        &self,
        key: &'static str,
        options: &'static [&'static str],
        cx: &mut Context<Self>,
    ) -> Div {
        self.segments().children(options.iter().copied().map(|o| {
            self.segment(
                format!("choice-{key}-{o}"),
                o,
                self.value(key) == o,
                cx,
                move |s, _| {
                    s.fields.insert(key.into(), o.into());
                },
            )
        }))
    }
    pub(crate) fn dropdown(
        &self,
        key: &str,
        label: &str,
        options: Vec<(String, String)>,
        cx: &mut Context<Self>,
    ) -> Div {
        self.dropdown_with_availability(key, label, options, |_| true, cx)
    }
    pub(super) fn dropdown_with_availability(
        &self,
        key: &str,
        label: &str,
        options: Vec<(String, String)>,
        available: impl Fn(&str) -> bool,
        cx: &mut Context<Self>,
    ) -> Div {
        let selected = options
            .iter()
            .find(|(value, _)| value == self.value(key))
            .map(|(_, name)| name.as_str())
            .unwrap_or_else(|| self.value(key));
        let current = if selected.is_empty() {
            "Choose…"
        } else {
            selected
        };
        let open = self.view["dropdown"] == key;
        let name = key.to_owned();
        let mut control = col().gap_1().child(label.to_owned()).child(self.button(
            format!("select-{key}"),
            format!("{current}  ▾"),
            false,
            cx,
            move |s, _| s.view["dropdown"] = if open { Value::Null } else { json!(name) },
        ));
        if open {
            let menu = col()
                .id(SharedString::from(format!("menu-{key}")))
                .gap_1()
                .bg(self.theme.raised)
                .p_1()
                .rounded_md()
                .max_h(px(200.))
                .overflow_y_scroll();
            control = control.child(menu.children(options.into_iter().enumerate().map(
                |(i, (value, name))| {
                    let key = key.to_owned();
                    let enabled = available(&value);
                    self.button(
                        format!("select-{key}-{i}"),
                        name,
                        self.value(&key) == value,
                        cx,
                        move |s, _| {
                            if !enabled {
                                return;
                            }
                            s.fields.insert(key.clone(), value.clone());
                            s.view["dropdown"] = Value::Null;
                        },
                    )
                    .when(!enabled, |button| button.opacity(0.5).tab_stop(false))
                },
            )));
        }
        control
    }
    pub(crate) fn browse_local(&self, key: &'static str, cx: &mut Context<Self>) -> Stateful<Div> {
        self.button(
            format!("browse-{key}"),
            "Browse",
            false,
            cx,
            move |s, cx| {
                if s.data["daemon"]["mode"] != "managed" {
                    return;
                }
                let scope = s.view["scope"].clone();
                let panel = s.panel;
                let picker = cx.prompt_for_paths(gpui::PathPromptOptions {
                    files: false,
                    directories: true,
                    multiple: false,
                    prompt: None,
                });
                cx.spawn(async move |this, cx| {
                    let result = picker.await;
                    let _ = this.update(cx, |s, cx| {
                        if s.panel != panel || s.data["daemon"]["sessionId"] != scope {
                            return;
                        }
                        match result {
                            Ok(Ok(Some(paths))) => {
                                if let Some(path) = paths.first() {
                                    s.fields
                                        .insert(key.into(), path.to_string_lossy().into_owned());
                                }
                            }
                            Ok(Err(e)) => s.error = Some(e.to_string()),
                            _ => {}
                        }
                        cx.notify()
                    });
                })
                .detach();
            },
        )
    }
    pub(crate) fn bar(
        &self,
        id: impl Into<gpui::ElementId>,
        label: impl Into<SharedString>,
        amount: f64,
        total: f64,
    ) -> Stateful<Div> {
        let maximum = if total > 0. { total } else { 1. };
        let value = amount.clamp(0., total.max(0.));
        div()
            .id(id)
            .role(Role::ProgressIndicator)
            .aria_label(label)
            .aria_min_numeric_value(0.)
            .aria_max_numeric_value(maximum)
            .aria_numeric_value(value)
            .flex_none()
            .w_full()
            .h(px(5.))
            .rounded_full()
            .bg(self.theme.input)
            .child(
                div()
                    .h_full()
                    .rounded_full()
                    .bg(self.theme.accent_light)
                    .w(relative((value / maximum) as f32)),
            )
    }
    pub(crate) fn quota_summary(&self) -> Div {
        let quota = self.answer("quota");
        let (used, total) = (&quota["used"], &quota["total"]);
        if used.is_null() && total.is_null() {
            return self.muted(if self.pending.contains("quota") {
                "Loading quota…"
            } else {
                "Storage quota unavailable"
            });
        }
        col()
            .gap_1()
            .child(self.muted(format!("{} used of {}", size(used), size(total))))
            .child(self.bar(
                "quota-progress",
                "Storage used",
                used.as_f64().unwrap_or_default(),
                total.as_f64().unwrap_or_default(),
            ))
    }
}
