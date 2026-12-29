//! Repository contract, executed from src-tauri on the exact checked-out source,
//! including when the native test binary is reused from cache.
use std::{collections::BTreeMap, fs, path::Path};
use syn::visit::{self, Visit};

#[derive(Default)]
struct Audit {
    owner: String,
    values: BTreeMap<String, Vec<u64>>,
    issues: Vec<String>,
}

fn test_only(attrs: &[syn::Attribute]) -> bool {
    attrs.iter().any(|a| a.path().is_ident("cfg")
        && a.parse_args::<syn::Ident>().is_ok_and(|id| id == "test"))
}

impl Audit {
    fn inspect(&mut self, name: String, block: &syn::Block) {
        self.values.entry(name.clone()).or_default();
        let parent = std::mem::replace(&mut self.owner, name);
        self.visit_block(block);
        self.owner = parent;
    }

    fn inspect_small<'s>(&mut self, args: impl Iterator<Item = &'s syn::Expr>) {
        for expr in args {
            if let syn::Expr::Lit(syn::ExprLit { lit: syn::Lit::Int(n), .. }) = expr
                && let Ok(value @ 0..=1) = n.base10_parse::<u64>()
            {
                self.values.entry(self.owner.clone()).or_default().push(value);
            }
        }
    }

    fn semantic(&self) -> bool {
        matches!(self.owner.as_str(), "query" | "query_snapshot" | "bind_snapshot" | "bind_prepared" | "resolve_request" | "resolve_page"
            | "resolve" | "assist" | "symbols" | "saved_symbols" | "symbol_batch" | "editor_query")
    }
}

impl<'ast> Visit<'ast> for Audit {
    fn visit_item_mod(&mut self, item: &'ast syn::ItemMod) {
        if !test_only(&item.attrs) { visit::visit_item_mod(self, item); }
    }

    fn visit_item_fn(&mut self, item: &'ast syn::ItemFn) {
        if !test_only(&item.attrs) && !item.attrs.iter().any(|a| a.path().is_ident("test")) {
            self.inspect(item.sig.ident.to_string(), &item.block);
        }
    }

    fn visit_impl_item_fn(&mut self, item: &'ast syn::ImplItemFn) {
        if !test_only(&item.attrs) {
            self.inspect(item.sig.ident.to_string(), &item.block);
        }
    }

    fn visit_item_const(&mut self, item: &'ast syn::ItemConst) {
        let outer = self.owner.clone();
        if outer.is_empty() { self.owner = item.ident.to_string(); }
        self.visit_expr(&item.expr);
        self.owner = outer;
    }

    fn visit_type(&mut self, _: &'ast syn::Type) {}

    fn visit_expr_lit(&mut self, e: &'ast syn::ExprLit) {
        if let syn::Lit::Int(n) = &e.lit {
            let value = n.base10_parse::<u64>().expect("review integer in navigation code");
            if value > 1 {
                self.values.entry(self.owner.clone()).or_default().push(value);
            }
        }
    }

    fn visit_expr_if(&mut self, e: &'ast syn::ExprIf) {
        // The host revalidates a saved destination before opening it. Only
        // exempt this exact comparison with its fail-closed body, not query().
        if self.owner == "query_snapshot" && e.else_branch.is_none() {
            let allowed: syn::ExprIf = syn::parse_quote! {
                if file.canonicalize().ok().as_ref() != Some(&file)
                    || std::fs::read_to_string(file).ok().as_deref()
                        != cache.disk.get(p).map(AsRef::as_ref)
                {
                    return Err(STALE.into());
                }
            };
            if *e == allowed { return; }
        }
        visit::visit_expr_if(self, e);
    }

    fn visit_expr_call(&mut self, e: &'ast syn::ExprCall) {
        if self.owner == "open" && let syn::Expr::Path(p) = &*e.func
            && p.path.segments.last().is_some_and(|part| part.ident == "open_managed")
        {
            self.inspect_small(e.args.iter().rev().take(1));
        }
        if self.semantic() && let syn::Expr::Path(p) = &*e.func
            && p.path.segments.last().is_some_and(|part| matches!(part.ident.to_string().as_str(),
                "from_millis" | "from_secs" | "from_micros" | "timeout" | "with_capacity"))
        {
            self.inspect_small(e.args.iter());
        }
        visit::visit_expr_call(self, e);
    }

    fn visit_path(&mut self, path: &'ast syn::Path) {
        if self.semantic() && path.segments.len() > 1 && path.segments.iter().any(|part| matches!(
            part.ident.to_string().as_str(),
            "fs" | "File" | "OpenOptions" | "rusqlite" | "Connection" | "walkdir"
                | "read_dir" | "read_to_string" | "read_to_end" | "WalkDir"
        )) {
            self.issues.push(format!("{} bypasses host or Core", self.owner));
        }
        visit::visit_path(self, path);
    }

    fn visit_expr_method_call(&mut self, e: &'ast syn::ExprMethodCall) {
        if self.semantic() && matches!(e.method.to_string().as_str(),
            "read_dir" | "read_to_end" | "read_to_string" | "open_with_flags" | "read_link" | "metadata" | "symlink_metadata") {
            self.issues.push(format!("{}: {}", self.owner, e.method));
        }
        if self.semantic() && matches!(e.method.to_string().as_str(),
            "take" | "truncate" | "limit" | "min" | "max" | "chunks" | "skip" | "timeout") {
            self.inspect_small(e.args.iter());
        }
        visit::visit_expr_method_call(self, e);
    }
}

fn scan(source: &str) -> Audit {
    let mut result = Audit::default();
    result.visit_file(&syn::parse_file(source).unwrap());
    result
}

fn verify_scope(report: &Audit, scope: &str, expected: &[u64]) -> Result<(), String> {
    if !report.issues.is_empty() { return Err(format!("{:?}", report.issues)); }
    match report.values.get(scope) {
        Some(actual) if actual == expected => Ok(()),
        Some(actual) => Err(format!("expected {expected:?}, got {actual:?}")),
        None => Err(format!("missing {scope}")),
    }
}

#[test]
fn registered_navigation_boundaries() {
    let spec: serde_json::Value = serde_json::from_slice(
        &fs::read("../docs/code-editor/index-contract.json").unwrap()
    ).unwrap();
    assert_eq!(spec["languages"], serde_json::json!(["java", "web", "rust"]));
    let mut declared = BTreeMap::new();
    for row in spec["rules"].as_array().unwrap() {
        for field in ["file", "scope", "units", "basis", "effect", "boundary"] {
            assert!(!row[field].as_str().unwrap().trim().is_empty(), "{field}");
        }
        let key = (row["file"].as_str().unwrap(), row["scope"].as_str().unwrap());
        let values: Vec<u64> = serde_json::from_value(row["values"].clone()).unwrap();
        assert_eq!(values.len(), row["units"].as_str().unwrap().split(',').count());
        assert!(declared.insert(key, values).is_none());
    }
    for (file, scopes) in [
        ("live_navigation.rs", "MAX_BYTES shared_budget load query query_snapshot editor_query"),
        ("live_navigation/indexing.rs", "wait_for_release run"),
        ("language_services/domain/rebuild/background.rs", "background"),
        ("language_services/mod.rs", "SLICE symbols resolve resolve_page resolve_request"),
        ("language_services/domain.rs", "open install bind_snapshot bind_prepared prepare_java_relations"),
        ("language_services/search.rs", "symbol_batch"),
        ("language_services/saved_symbols.rs", "saved_symbols"),
        ("language_services/assistance.rs", "assist"),
    ] {
        let report = scan(&fs::read_to_string(Path::new("src").join(file)).unwrap());
        assert!(report.issues.is_empty(), "{file}: {:?}", report.issues);
        for scope in scopes.split_whitespace() {
            let expected = declared.remove(&(file, scope)).unwrap_or_default();
            verify_scope(&report, scope, &expected).unwrap_or_else(|error| {
                panic!("{file}/{scope}: review scope, units, approval, consequence and boundary test: {error}")
            });
        }
    }
    assert!(declared.is_empty(), "orphaned entries: {declared:?}");
}

#[test]
fn catches_undeclared_capacity_and_direct_query_io() {
    let managed = scan("fn open() { Runtime::open_managed(scope, root, budget, dir, 0); }");
    verify_scope(&managed, "open", &[0]).unwrap();
    for bad in [
        "fn open() { Runtime::open_managed(scope, root, budget, dir, 1); }",
        "fn resolve() { results.take(47); }",
        "fn resolve() { fn helper() {} std::fs::read(path); }",
        "fn resolve() { fn helper() {} results.take(47); }",
        "fn resolve() { results.take(1); }",
        "fn resolve() { results.truncate(0); }",
        "fn query() { std::fs::read(path); }",
        "fn assist() { Duration::from_secs(1); }",
        "fn bind_snapshot() { std::fs::read_dir(root); }",
        "use std::fs as disk; fn resolve() { disk::read_to_string(path); }",
        "fn assist() { rusqlite::Connection::open(db); }",
        "fn symbols() { Duration::from_millis(999); }",
    ] {
        let scope = bad.split_once("fn ").unwrap().1.split('(').next().unwrap();
        let report = scan(bad);
        assert!(report.values.contains_key(scope));
        assert!(verify_scope(&report, scope, &[]).is_err(), "unprotected: {bad}");
    }
    let valid = scan("#[cfg(test)] fn resolve() { std::fs::read(p); } fn query() { results.take(47); }");
    assert!(!valid.values.contains_key("resolve"));
    verify_scope(&valid, "query", &[47]).unwrap();
}
