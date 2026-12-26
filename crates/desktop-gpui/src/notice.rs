use super::*;
use crate::storage::controls::bold;

impl Desktop {
    pub(crate) fn notification_settings(&self, cx: &mut Context<Self>) -> Div {
        let cfg = &self.data["settings"]["notifications"];
        let mut section = self.preferences("Notifications").child(self.options_row(
            "notifications",
            "delivery",
            "Delivery",
            &[
                ("overlay", "In-app overlay"),
                ("system", "System notification"),
                ("both", "Both"),
            ],
            cx,
        ));
        if cfg["delivery"] != "system" {
            section = section
                .child(self.options_row(
                    "notifications",
                    "style",
                    "Overlay style",
                    &[("tray", "Tray"), ("console", "Console"), ("drip", "Drip")],
                    cx,
                ))
                .child(self.options_row(
                    "notifications",
                    "position",
                    "Overlay position",
                    &[
                        ("auto", "Auto"),
                        ("top-left", "Top left"),
                        ("top-center", "Top center"),
                        ("top-right", "Top right"),
                        ("bottom-left", "Bottom left"),
                        ("bottom-center", "Bottom center"),
                        ("bottom-right", "Bottom right"),
                    ],
                    cx,
                ));
            if cfg["style"] == "drip" {
                section =
                    section.child(self.setting("notifications", "dripLip", "Show drip handle", cx));
            }
        }
        section
            .child(self.setting("notifications", "daemonErrors", "Daemon error alerts", cx))
            .child(
                self.button("notify", "Send test notice", false, cx, |s, cx| {
                    s.show_notice("This is a test notification.", cx)
                }),
            )
    }
    pub(crate) fn show_notice(&mut self, message: &str, cx: &mut Context<Self>) {
        let cfg = &self.data["settings"]["notifications"];
        if cfg["delivery"] != "overlay" {
            cx.show_system_notification(gpui::SystemNotification {
                tag: "ludyrudy".into(),
                title: "LudyRudy".into(),
                body: message.to_owned().into(),
                actions: vec![],
            });
        }
        if cfg["delivery"] == "system" {
            return;
        }
        let delay = Duration::from_millis(cfg["durationMs"].as_u64().unwrap_or(6000));
        self.view["notice"] = json!(message);
        self.tasks.insert(
            "notice",
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(delay).await;
                let _ = this.update(cx, |s, cx| {
                    s.view["notice"] = Value::Null;
                    cx.notify()
                });
            }),
        );
        cx.notify();
    }
    pub(crate) fn notice(&self, cx: &mut Context<Self>) -> Option<Div> {
        let message = self.view["notice"].as_str()?;
        let cfg = &self.data["settings"]["notifications"];
        let position = string(&cfg["position"]);
        let t = self.theme;
        let width = 340.;
        let mut card = self
            .card()
            .absolute()
            .w(px(width))
            .p_3()
            .gap_1()
            .shadow_lg()
            .bg(t.raised)
            .border_color(t.border_strong);
        card = if position.starts_with("top") {
            card.top_3()
        } else {
            card.bottom_3()
        };
        card = if position.ends_with("left") {
            card.left_3()
        } else if position.ends_with("center") {
            card.left(px((self.width - width) / 2.))
        } else {
            card.right_3()
        };
        if cfg["style"] == "console" {
            card = card.font_family("Consolas").bg(t.sunken);
        }
        if cfg["style"] == "drip" && cfg["dripLip"] == true {
            card = card.child(
                div()
                    .mx_auto()
                    .w(px(40.))
                    .h(px(4.))
                    .rounded_full()
                    .bg(t.accent_light),
            );
        }
        Some(
            card.child(
                row()
                    .child(img("relay.svg").size(px(20.)))
                    .child(bold("LudyRudy").mr_auto())
                    .child(self.button("close-notice", "×", false, cx, |s, _| {
                        s.view["notice"] = Value::Null
                    })),
            )
            .child(message.to_owned()),
        )
    }
}
