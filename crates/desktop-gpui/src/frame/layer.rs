use gpui::{
    AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement,
    LayoutId, Pixels, Role, Window, accesskit,
};

// Keep element IDs stable across dialog transitions. Only the accessibility subtree changes.
pub(super) struct Layer {
    id: &'static str,
    covered: bool,
    child: AnyElement,
}

pub(super) fn layer(id: &'static str, covered: bool, child: impl IntoElement) -> Layer {
    Layer {
        id,
        covered,
        child: child.into_any_element(),
    }
}

impl Element for Layer {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        Some(self.id.into())
    }
    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }
    fn a11y_role(&self) -> Option<Role> {
        Some(Role::GenericContainer)
    }
    fn write_a11y_info(&self, node: &mut accesskit::Node) {
        if self.covered {
            node.set_hidden();
        }
    }

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        w: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        Element::request_layout(&mut self.child, id, inspector, w, cx)
    }
    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        state: &mut (),
        w: &mut Window,
        cx: &mut App,
    ) {
        Element::prepaint(&mut self.child, id, inspector, bounds, state, w, cx)
    }
    fn paint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        state: &mut (),
        prepaint: &mut (),
        w: &mut Window,
        cx: &mut App,
    ) {
        Element::paint(
            &mut self.child,
            id,
            inspector,
            bounds,
            state,
            prepaint,
            w,
            cx,
        )
    }
}
