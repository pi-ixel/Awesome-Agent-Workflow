// DrawingML numeric animation values in slide coordinates.
pub(super) fn coefficients(axis: &str, value: &str) -> Option<[f64; 5]> {
    if value.len() > 128 || !value.is_ascii() { return None; }
    let mut formula = Formula { axis, input: value.as_bytes() };
    let result = formula.sum()?;
    (formula.input.is_empty() && result.iter().all(|value| value.is_finite() && value.abs() <= 10000.0))
        .then_some(result)
}

struct Formula<'a> {
    axis: &'a str,
    input: &'a [u8],
}

impl Formula<'_> {
    fn take(&mut self, token: u8) -> bool {
        if let Some(tail) = self.input.strip_prefix(&[token]) {
            self.input = tail;
            return true;
        }
        false
    }

    fn sum(&mut self) -> Option<[f64; 5]> {
        let mut value = self.product()?;
        loop {
            let sign = if self.take(b'+') { 1.0 } else if self.take(b'-') { -1.0 } else { break };
            let term = self.product()?;
            for (component, term) in value.iter_mut().zip(term) { *component += sign * term; }
        }
        Some(value)
    }

    fn product(&mut self) -> Option<[f64; 5]> {
        let mut value = self.atom()?;
        loop {
            let multiply = if self.take(b'*') { true } else if self.take(b'/') { false } else { break };
            let right = self.atom()?;
            let scalar = |v: [f64; 5]| v[0] == 0.0 && v[2] == 0.0 && v[3] == 0.0 && v[4] == 0.0;
            value = if multiply && scalar(right) {
                value.map(|coefficient| coefficient * right[1])
            } else if multiply && scalar(value) {
                right.map(|coefficient| coefficient * value[1])
            } else if !multiply && scalar(right) && right[1] != 0.0 {
                value.map(|coefficient| coefficient / right[1])
            } else { return None; };
        }
        Some(value)
    }

    fn atom(&mut self) -> Option<[f64; 5]> {
        if self.take(b'-') { return Some(self.atom()?.map(|value| -value)); }
        if self.take(b'+') { return self.atom(); }
        if self.take(b'(') {
            let value = self.sum()?;
            return self.take(b')').then_some(value);
        }
        self.take(b'#');
        let length = self.input.iter().take_while(|byte| byte.is_ascii_alphanumeric() || **byte == b'_' || **byte == b'.').count();
        let (head, tail) = self.input.split_at(length);
        self.input = tail;
        let token = std::str::from_utf8(head).ok()?;
        Some(match token {
            _ if token == self.axis => [1.0, 0.0, 0.0, 0.0, 0.0],
            "ppt_x" if self.axis == "ppt_y" => [0.0, 0.0, 0.0, 0.0, 1.0],
            "ppt_y" if self.axis == "ppt_x" => [0.0, 0.0, 0.0, 0.0, 1.0],
            "ppt_h" => [0.0, 0.0, 1.0, 0.0, 0.0],
            "ppt_w" => [0.0, 0.0, 0.0, 1.0, 0.0],
            _ => [0.0, token.parse().ok()?, 0.0, 0.0, 0.0],
        })
    }
}

#[cfg(test)]
#[test]
fn native_geometry_formulas_remain_linear() {
    assert_eq!(coefficients("ppt_y", "#ppt_y-(0.354*#ppt_w-0.172*#ppt_h)"), Some([1.0, 0.0, 0.172, -0.354, 0.0]));
    assert_eq!(coefficients("ppt_x", "(ppt_w*0.50)"), Some([0.0, 0.0, 0.0, 0.5, 0.0]));
    assert_eq!(coefficients("ppt_y", "(-#ppt_h/2)"), Some([0.0, 0.0, -0.5, 0.0, 0.0]));
    assert_eq!(coefficients("ppt_x", "ppt_x+0.5*(1-ppt_y)"), Some([1.0, 0.5, 0.0, 0.0, -0.5]));
    assert_eq!(coefficients("ppt_y", "ppt_w*ppt_h"), None);
}
