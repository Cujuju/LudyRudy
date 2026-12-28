use super::*;
use tray_icon::{
    Icon, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
};

/// macOS sizes the icon in points. Two pixels per point stay sharp on Retina displays.
const PIXELS_PER_POINT: u32 = if cfg!(target_os = "macos") { 2 } else { 1 };

pub struct Tray {
    icon: TrayIcon,
    last: Vec<(String, String, bool)>,
}
impl Tray {
    pub fn new(_cx: &App) -> Option<Self> {
        let rgba = tray_image(TRAY_WIDTH * PIXELS_PER_POINT)?;
        let (width, height) = rgba.dimensions();
        let icon =
            Icon::from_rgba_with_scale(rgba.into_raw(), width, height, PIXELS_PER_POINT.into())
                .ok()?;
        let icon = TrayIconBuilder::new()
            .with_tooltip("LudyRudy")
            .with_icon(icon)
            .with_menu_on_left_click(false)
            .with_menu(Box::new(Menu::new()))
            .build()
            .ok()?;
        Some(Self { icon, last: vec![] })
    }
    pub fn sync(&mut self, data: &Value) {
        let entries = items(data);
        if entries == self.last {
            return;
        }
        let menu = Menu::new();
        for (id, label, enabled) in &entries {
            if id == "restart" && menu.append(&PredefinedMenuItem::separator()).is_err() {
                return;
            }
            if menu
                .append(&MenuItem::with_id(
                    id.as_str(),
                    label.replace('&', "&&"),
                    *enabled,
                    None,
                ))
                .is_err()
            {
                return;
            }
        }
        let _ = self.icon.set_tooltip(Some(format!(
            "LudyRudy · rclone {}",
            string(&data["daemon"]["state"])
        )));
        self.icon.set_menu(Some(Box::new(menu)));
        self.last = entries;
    }
    pub fn event() -> Option<String> {
        if let Ok(e) = MenuEvent::receiver().try_recv() {
            return Some(e.id.0);
        }
        while let Ok(event) = TrayIconEvent::receiver().try_recv() {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: tray_icon::MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                return Some("open".into());
            }
        }
        None
    }
}
