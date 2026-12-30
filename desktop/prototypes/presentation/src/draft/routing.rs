use super::*;

// A native bentConnector3 has one movable vertical segment. A bentConnector5
// adds a horizontal bypass between two vertical segments. Never flatten to ink.
pub(super) fn plan(
    slide: &Slide,
    points: &mut [f64; 4],
    links: Connections,
    kind: GeometryKind,
    allow_extra_bends: bool,
    changed: &BTreeMap<&String, [f64; 5]>,
) -> Option<Vec<f64>> {
    let mut frame = *points;
    // A native adjustment is a fraction of the frame. Give a flat bypass
    // a small representable extent, rounded to whole OOXML units.
    for axis in 0..2 {
        if frame[axis] == frame[axis + 2] {
            frame[axis + 2] += 595. / 9525.;
        }
    }
    let route = find_path(slide, frame, links, kind, allow_extra_bends, changed)?;
    let count = route.len();
    let route = normalized_guides(route, count).ok()?;
    if route.iter().any(|v| !(0.0..=1.0).contains(v)) {
        *points = frame;
    }
    Some(route)
}

// Older files used 1/16 px before rounding the frame to 595 OOXML units.
// Compare against that exact route too, without treating nearby manual edits as automatic.
pub(super) fn automatic(slide: &Slide, line: &Shape, geometry: &document::Geometry) -> bool {
    if geometry.route == geometry.kind.default_guides() {
        return true;
    }
    let Some(route) = &geometry.route else { return false };
    let Some(mut prior) = line.endpoints else { return false };
    let matches = |frame: &mut [f64; 4]| {
        plan(slide, frame, line.connections, geometry.kind, false, &BTreeMap::new()).as_ref() == Some(route)
    };
    if matches(&mut prior) {
        return true;
    }
    for axis in 0..2 {
        if ((prior[axis + 2] - prior[axis]) * 9525. - 595.).abs() < 0.001 {
            prior[axis + 2] = prior[axis] + 0.0625;
            return matches(&mut prior);
        }
    }
    false
}

fn find_path(
    slide: &Slide,
    points: [f64; 4],
    links: Connections,
    kind: GeometryKind,
    allow_extra_bends: bool,
    changed: &BTreeMap<&String, [f64; 5]>,
) -> Option<Vec<f64>> {
    let [x, y, end_x, end_y] = points;
    let (dx, dy) = (end_x - x, end_y - y);
    let mut obstacles = Vec::new();
    for target in slide.connection_targets() {
        if matches!(target, document::ConnectionTarget::Shape(s) if s.endpoints.is_some()) {
            continue;
        }
        let Some(id) = document::object_number(target.id()) else {
            continue;
        };
        if links.iter().flatten().any(|link| link.target == id) {
            continue;
        }
        let [a, b, w, h, rotation] = changed
            .get(target.id())
            .copied()
            .unwrap_or_else(|| target.bounds());
        let (bounds, angle, _) = match slide.grouping.placement(id).ok()? {
            Some(frame) => frame.member([a, b, w, h], rotation, [false; 2]).ok()?,
            None => ([a, b, w, h], rotation, [false; 2]),
        };
        let [a, b, w, h] = bounds;
        let (sin, cos) = angle.to_radians().sin_cos();
        let (cx, cy) = (a + w / 2., b + h / 2.);
        let rx = (w * cos.abs() + h * sin.abs()) / 2. + 6.;
        let ry = (w * sin.abs() + h * cos.abs()) / 2. + 6.;
        let inside = |u: f64, v: f64| (u - cx).abs() < rx && (v - cy).abs() < ry;
        if !inside(x, y) && !inside(end_x, end_y) {
            obstacles.push([cx - rx, cy - ry, cx + rx, cy + ry]);
        }
    }
    let clear = |a: f64, b: f64, c: f64, d: f64| {
        !obstacles
            .iter()
            .any(|&[l, t, r, u]| a.min(c) < r && a.max(c) > l && b.min(d) < u && b.max(d) > t)
    };
    let mid = (x + end_x) / 2.;
    let mut columns = vec![mid];
    for &[l, _, r, _] in &obstacles {
        columns.extend([l - 1., r + 1.]);
    }
    columns.sort_by(|a, b| (a - mid).abs().total_cmp(&(b - mid).abs()));
    let ratio = |v: f64, span: f64| if span == 0. { 0.5 } else { v / span };
    for c in columns {
        if dx.abs() > 0.1 && (c < x.min(end_x) || c > x.max(end_x)) {
            continue;
        }
        if dx == 0. && c != x {
            continue;
        }
        if clear(x, y, c, y) && clear(c, y, c, end_y) && clear(c, end_y, end_x, end_y) {
            let t = ratio(c - x, dx);
            if t.abs() > 21474. {
                continue;
            }
            return Some(if kind == GeometryKind::Elbow5 {
                vec![t, 0.5, t]
            } else {
                vec![t]
            });
        }
    }
    if !allow_extra_bends && kind != GeometryKind::Elbow5 {
        return None;
    }
    let mut rows: Vec<_> = obstacles
        .iter()
        .flat_map(|&[_, t, _, u]| [t - 1., u + 1.])
        .collect();
    rows.sort_by(|a, b| {
        ((a - y).abs() + (a - end_y).abs()).total_cmp(&((b - y).abs() + (b - end_y).abs()))
    });
    let inset = dx.signum() * (dx.abs() / 4.).min(12.);
    let (p, q) = (x + inset, end_x - inset);
    for v in rows {
        if v < 0.
            || dy == 0.
            || !clear(x, y, p, y)
            || !clear(p, y, p, v)
            || !clear(p, v, q, v)
            || !clear(q, v, q, end_y)
            || !clear(q, end_y, end_x, end_y)
        {
            continue;
        }
        return normalized_guides(vec![ratio(p - x, dx), (v - y) / dy, ratio(q - x, dx)], 3).ok();
    }
    None
}
