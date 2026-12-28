fn audit(_source: &str) -> Vec<String> { Vec::new() }

#[test]
fn catches_undeclared_capacity_and_direct_query_io() {
    for bad in [
        "fn resolve() { results.take(47); }",
        "fn bind_snapshot() { std::fs::read_dir(root); }",
        "use std::fs as disk; fn resolve() { disk::read_to_string(path); }",
        "fn assist() { rusqlite::Connection::open(db); }",
        "fn symbols() { Duration::from_millis(999); }",
    ] {
        assert!(!audit(bad).is_empty(), "unprotected: {bad}");
    }
    assert!(audit("#[cfg(test)] fn resolve() { std::fs::read(p); }").is_empty());
}
