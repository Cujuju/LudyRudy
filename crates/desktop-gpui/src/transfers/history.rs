use super::*;
fn route_path(path: &str, source: bool) -> (&str, &str) {
    if source {
        path.rsplit_once('/').unwrap_or(("", path))
    } else {
        (path, "")
    }
}
impl Desktop {
    fn route_link(
        &self,
        index: usize,
        location: &Value,
        label: String,
        source: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let target = &location["target"];
        let remote = text(&target["remote"]);
        if remote.is_empty()
            || !list(&self.data["remotes"])
                .iter()
                .any(|r| r["name"] == remote)
        {
            return div()
                .min_w_0()
                .when(source, |d| {
                    d.font_family(MONO).font_weight(FontWeight::SEMIBOLD)
                })
                .child(label)
                .into_any_element();
        }
        let path = string(&target["path"]);
        let (parent, query) = route_path(path, source);
        let parent = parent.to_owned();
        let query = query.to_owned();
        div()
            .id((if source { "source" } else { "destination" }, index))
            .role(Role::Link)
            .focusable()
            .tab_stop(true)
            .aria_label(format!(
                "{} {label}",
                if source {
                    "Find source file in Browser"
                } else {
                    "Browse destination folder"
                }
            ))
            .min_w_0()
            .font_family(MONO)
            .when(source, |d| d.font_weight(FontWeight::SEMIBOLD))
            .focus_visible({
                let ring = self.theme.focus_ring();
                move |s| s.shadow(ring)
            })
            .text_color(self.theme.accent_light)
            .cursor_pointer()
            .hover(|b| b.underline())
            .child(label)
            .on_click(cx.listener(move |s, _, _, cx| s.browse_to(&remote, &parent, &query, cx)))
            .into_any_element()
    }
    pub(super) fn history(&self, jobs: bool, cx: &mut Context<Self>) -> Div {
        let mut card = self.card().flex_none().gap_0();
        if jobs {
            let runs = list(&self.data["runs"]);
            if runs.is_empty() {
                card = card.child(self.muted("No job runs yet.").p_4());
            }
            for (i, run) in runs.iter().enumerate() {
                let name = list(&self.data["settings"]["jobs"])
                    .iter()
                    .find(|j| j["id"] == run["jobId"])
                    .map_or("Deleted job", |j| string(&j["name"]));
                let stamp = if run["finishedAt"].is_null() {
                    &run["startedAt"]
                } else {
                    &run["finishedAt"]
                };
                card = card.child(
                    col()
                        .px_4()
                        .py_2()
                        .gap_1()
                        .when(i + 1 < runs.len(), |d| d.border_b_1())
                        .border_color(self.theme.border)
                        .child(
                            row()
                                .justify_between()
                                .child(bold(name.to_owned()))
                                .child(self.run_badge(run)),
                        )
                        .child(self.muted(time(stamp, true)))
                        .when(run["error"].is_string(), |d| {
                            d.child(
                                self.muted(text(&run["error"]))
                                    .text_color(self.theme.red_light),
                            )
                        }),
                );
            }
        } else {
            if self.data["daemon"]["state"] != "running" || self.data["stats"].is_null() {
                return card.child(
                    self.muted("Connect to rclone to view completed transfers.")
                        .p_4(),
                );
            }
            let items = list(self.answer("completedTransfers"));
            if items.is_empty() {
                let label = if self.pending.contains("completedTransfers") {
                    "Loading history…"
                } else {
                    "No completed transfers."
                };
                card = card.child(self.muted(label).p_4());
                if self.error.is_some() {
                    card = card.child(self.command(
                        "retry-history",
                        "Retry",
                        "completedTransfers",
                        json!([]),
                        cx,
                    ));
                }
            }
            for (i, item) in items.iter().enumerate() {
                let failed = item["failed"] == true;
                let label = if failed {
                    "Failed"
                } else if item["checked"] == true {
                    "Checked"
                } else {
                    "Transferred"
                };
                let destination = &item["destination"];
                let folder = destination["display"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Unrecorded");
                let key = |name: &'static str| {
                    div()
                        .flex_none()
                        .w(px(30.))
                        .text_color(self.theme.secondary)
                        .child(name)
                };
                card = card.child(
                    col()
                        .px_4()
                        .py_2()
                        .gap_1()
                        .when(i + 1 < items.len(), |d| d.border_b_1())
                        .border_color(self.theme.border)
                        .child(
                            row()
                                .justify_between()
                                .child(self.route_link(
                                    i,
                                    &item["source"],
                                    text(&item["name"]),
                                    true,
                                    cx,
                                ))
                                .child(
                                    div()
                                        .text_color(self.theme.secondary)
                                        .child(label)
                                        .when(failed, |s| s.text_color(self.theme.red_light)),
                                ),
                        )
                        .child(
                            row().items_start().child(key("From")).child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .whitespace_normal()
                                    .child(location(&item["source"])),
                            ),
                        )
                        .child(
                            row().items_start().child(key("To")).child(
                                row()
                                    .flex_1()
                                    .min_w_0()
                                    .flex_wrap()
                                    .child(self.route_link(
                                        i,
                                        destination,
                                        folder.to_owned(),
                                        false,
                                        cx,
                                    ))
                                    .when_some(
                                        destination["currentMount"]
                                            .as_str()
                                            .filter(|p| !p.is_empty()),
                                        |d, point| d.child(format!("· Current mount {point}")),
                                    ),
                            ),
                        )
                        .child(div().text_color(self.theme.secondary).child(format!(
                            "{} of {} · {} · {}",
                            size(&item["bytes"]),
                            size(&item["size"]),
                            elapsed(item),
                            time(&item["completedAt"], true)
                        ))),
                );
            }
        }
        card
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sources_filter_by_filename_but_destinations_open_the_directory() {
        let path = "Projects/annual report.pdf";
        assert_eq!(route_path(path, true), ("Projects", "annual report.pdf"));
        assert_eq!(route_path(path, false), (path, ""));
        assert_eq!(route_path("report.pdf", true), ("", "report.pdf"));
    }
}
