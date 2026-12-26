mod drives;
use super::*;
use crate::storage::controls::{bold, text, time};

fn provider_label(kind: &str) -> &str {
    match kind {
        "drive" => "Google Drive",
        "b2" => "Backblaze B2",
        "s3" => "S3",
        "sftp" => "SFTP",
        "crypt" => "Encrypted",
        _ => kind,
    }
}
fn logo(kind: &str, t: Theme) -> AnyElement {
    match kind {
        "drive" | "b2" | "s3" | "onedrive" | "dropbox" | "box" | "mega" => {
            provider(kind, 16.).into_any_element()
        }
        "sftp"=>art(format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"><path d="M2 3L7 8 2 13M8 13H15" stroke="{}" stroke-width="1.5" fill="none"/></svg>"#,hex(t.secondary))).size(px(16.)).into_any_element(),
        _ => icon(
            if kind == "crypt" {
                "lock-keyhole"
            } else {
                "cloud"
            },
            16.,
            t.accent_light,
        )
        .into_any_element(),
    }
}
impl Desktop {
    pub(crate) fn graph(&self) -> AnyElement {
        let t = self.theme;
        let stats = &self.data["stats"];
        let speed = stats["speed"].as_f64().unwrap_or_default();
        let peak = self.speeds.iter().fold(1f64, |n, (_, s)| n.max(*s));
        let now = self
            .speeds
            .back()
            .map(|(t, _)| *t)
            .unwrap_or_else(std::time::Instant::now);
        let points = self
            .speeds
            .iter()
            .map(|(time, value)| {
                format!(
                    "{:.1},{:.1}",
                    600. - now.duration_since(*time).as_secs_f64() * 10.,
                    96. - value / peak * 88.
                )
            })
            .collect::<Vec<_>>();
        let chart = art(format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="72" viewBox="0 0 600 100" preserveAspectRatio="none"><path d="M0 10H600 M0 52H600 M0 96H600" stroke="{}" stroke-dasharray="4 6"/><polyline points="{}" stroke="{}" stroke-width="2.5" fill="none"/><circle cx="596" cy="{}" r="4" fill="{}"/></svg>"##,
            hex(t.border_strong),
            points.join(" "),
            hex(t.accent_light),
            96. - speed / peak * 88.,
            hex(t.accent_light)
        ));
        let compact = self.page == "Dashboard";
        self.card()
            .flex_1()
            .min_h(px(125.))
            .when(self.page == "Dashboard", |d| d.flex_basis(px(0.)))
            .px_4()
            .py_2()
            .gap_1()
            .bg(gpui::linear_gradient(
                165.,
                gpui::linear_color_stop(t.sunken, 0.),
                gpui::linear_color_stop(t.surface, 1.),
            ))
            .child(
                row()
                    .child(icon("activity", 16., t.secondary))
                    .child(self.muted("Transfer speed"))
                    .when(compact, |d| {
                        d.child(self.muted(format!(
                            "· Cap {}",
                            stats["bwLimit"].as_str().unwrap_or("off")
                        )))
                    })
                    .child(
                        bold(format!("{}/s", bytes(speed)))
                            .ml_auto()
                            .text_size(px(if compact { 15. } else { 25. })),
                    ),
            )
            .child(
                chart
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .object_fit(gpui::ObjectFit::Fill),
            )
            .child(
                row()
                    .justify_between()
                    .child(self.muted(format!(
                        "{} transferred",
                        bytes(stats["bytes"].as_f64().unwrap_or_default())
                    )))
                    .child(self.muted("Last 60 seconds")),
            )
            .into_any_element()
    }

    fn dash_section(
        &self,
        label: &'static str,
        page: Option<&'static str>,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        self.card()
            .id(label)
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .child(
                row()
                    .justify_between()
                    .h(px(36.))
                    .flex_none()
                    .px_4()
                    .border_b_1()
                    .border_color(t.border)
                    .child(bold(label).font_weight(FontWeight::BOLD).text_size(px(15.)))
                    .when_some(page, |h, p| {
                        h.child(
                            div()
                                .id(format!("go-{p}"))
                                .cursor_pointer()
                                .text_color(t.accent_light)
                                .on_click(cx.listener(move |s, _, _, cx| s.navigate(p, cx)))
                                .child(format!("View {}", p.to_lowercase())),
                        )
                    }),
            )
    }

    pub(crate) fn dashboard(&self, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let mut page = col()
            .id("dashboard")
            .size_full()
            .gap_2()
            .overflow_y_scroll();
        let remotes = list(&self.data["remotes"]);
        if let Some(guide) = self.setup_guide(cx) {
            page = page.child(guide);
        }
        let mut activity = self.dash_section("Transfer activity", Some("Transfers"), cx);
        let transfers = list(&self.data["stats"]["transferring"]);
        for item in transfers {
            activity = activity.child(
                col()
                    .px_4()
                    .py_2()
                    .gap_1()
                    .child(
                        row()
                            .child(icon("activity", 15., t.secondary))
                            .child(bold(text(&item["name"]))),
                    )
                    .child(self.muted(format!(
                        "{}/s / {} transferred",
                        bytes(item["speed"].as_f64().unwrap_or_default()),
                        bytes(item["bytes"].as_f64().unwrap_or_default())
                    )))
                    .child(self.bar(
                        item["bytes"].as_f64().unwrap_or_default(),
                        item["size"].as_f64().unwrap_or_default(),
                    )),
            );
        }
        if transfers.is_empty() {
            activity = activity.child(self.muted("No active transfers.").p_4())
        }
        let mut storage = self.dash_section("Remotes and storage", Some("Storage"), cx);
        for r in remotes {
            let name = text(&r["name"]);
            let kind = string(&r["type"]);
            let quota = self.answer("quota");
            let checked = self.view["quota"] == name && quota["total"].is_number();
            storage = storage.child(
                row()
                    .px_4()
                    .min_h(px(28.))
                    .border_b_1()
                    .border_color(t.border)
                    .child(logo(kind, t))
                    .child(bold(name.clone()))
                    .child(self.muted(provider_label(kind).to_owned()))
                    .when(kind == "crypt", |b| {
                        b.child(self.muted(format!(
                            "{}:{}",
                            string(&r["targetRemote"]),
                            string(&r["targetPath"])
                        )))
                    })
                    .child(
                        div()
                            .id(format!("quota-{name}"))
                            .ml_auto()
                            .text_color(t.accent_light)
                            .cursor_pointer()
                            .text_size(px(12.))
                            .child(if checked {
                                format!(
                                    "{} free",
                                    bytes(quota["free"].as_f64().unwrap_or_default())
                                )
                            } else {
                                "Check quota".to_owned()
                            })
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.results.remove("quota");
                                s.view["quota"] = json!(name);
                                s.invoke("quota", json!([name]), cx)
                            })),
                    ),
            );
        }
        let mut runs = self.dash_section("Recent job runs", None, cx);
        let recent = list(&self.data["runs"]);
        if recent.is_empty() {
            runs = runs.child(self.muted("No job runs yet.").p_4());
        }
        for run in recent.iter().take(3) {
            let job = list(&self.data["settings"]["jobs"])
                .iter()
                .find(|j| j["id"] == run["jobId"]);
            runs = runs.child(
                row()
                    .p_3()
                    .child(bold(
                        job.map(|j| text(&j["name"]))
                            .unwrap_or_else(|| "Deleted job".into()),
                    ))
                    .child(text(&run["state"]))
                    .child(self.muted(time(&run["startedAt"], true))),
            );
        }
        page.child(self.drive_bay(cx))
            .child(
                row()
                    .flex_none()
                    .h(px(138.))
                    .items_stretch()
                    .child(self.graph())
                    .child(activity),
            )
            .when_some(self.prerequisites(cx), |d, b| d.child(b))
            .child(
                row()
                    .items_stretch()
                    .flex_1()
                    .min_h(px(120.))
                    .child(storage)
                    .child(runs),
            )
            .into_any_element()
    }
}
