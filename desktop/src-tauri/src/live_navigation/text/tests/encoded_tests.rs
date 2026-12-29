use super::*;

fn encoded(text: &str, codec: &str) -> Vec<u8> {
    match codec {
        "gb18030" => encoding_rs::GB18030.encode(text).0.into_owned(),
        _ => "\u{feff}"
            .encode_utf16()
            .chain(text.encode_utf16())
            .flat_map(|n| {
                if codec == "utf-16le" {
                    n.to_le_bytes()
                } else {
                    n.to_be_bytes()
                }
            })
            .collect(),
    }
}

#[test]
fn encoded_search_matches_original_bytes_and_rejects_changed_evidence() {
    for codec in ["utf-16le", "utf-16be", "gb18030"] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let path = root.join("source.java");
        let long = format!("{}终点", "甲".repeat(690));
        let plain = format!("header\r\nA😀中文命中尾\r\n前行\r\n跨行\r\n{long}\r\n尾巴命中尾");
        let data = encoded(&plain, codec);
        for (query, expected, line, column) in [
            ("中文命中尾", "中文命中尾", 2, 4),
            ("中文命.尾", "中文命中尾", 2, 4),
            ("前行\n跨行", "前行\r\n跨行", 3, 1),
            (long.as_str(), long.as_str(), 5, 1),
            ("尾巴命中尾", "尾巴命中尾", 6, 1),
        ] {
            std::fs::write(&path, &data).unwrap();
            let mut c = search(&root, "unused", Files::new());
            c.filters = Filters::compile(&json!({"regex":query.contains('.')}), query).unwrap();
            let p = page(&mut c, &root, 0);
            let row = &p["items"][0];
            assert_eq!(row["line"], line, "{codec} {p}");
            assert_eq!(row["column"], column);
            assert_eq!(p["partial"], false);
            let start = plain.find(expected).unwrap();
            let a = encoded(&plain[..start], codec).len();
            let b = encoded(&plain[..start + expected.len()], codec).len();
            assert_eq!(row["hitByte"], a);
            assert_eq!(row["endByte"], b);
            assert_eq!(row["encoding"], codec);
            assert!(confirm(&root, &c.key, row, None, || Ok(())).unwrap());
            let mut forged = row.clone();
            forged["encoding"] = json!("utf-8");
            assert!(!confirm(&root, &c.key, &forged, None, || Ok(())).unwrap());
            let m = std::fs::metadata(&path).unwrap().modified().unwrap();
            let mut bad = data.clone();
            bad[a] ^= 1;
            std::fs::write(&path, bad).unwrap();
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(m)
                .unwrap();
            assert!(!confirm(&root, &c.key, row, None, || Ok(())).unwrap());
        }
    }
}

#[test]
fn encoded_search_carries_scalar_and_line_boundaries_and_keeps_tail() {
    for codec in ["utf-16le", "utf-16be", "gb18030"] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let name = "views.java";
        let text = format!(
            "中文{}😀\r\n尾部\r\n{}",
            "x".repeat(8315),
            "数据😀\r\n".repeat(3000)
        );
        std::fs::write(root.join(name), encoded(&text, codec)).unwrap();
        let mut c = search(&root, "数据", Files::new());
        let mut n = 0;
        loop {
            let p = page(&mut c, &root, n);
            assert_eq!(p["partial"], false);
            for r in p["items"].as_array().unwrap() {
                assert_eq!(r["line"], n + 3);
                n += 1;
            }
            if p["done"] == true {
                break;
            }
        }
        assert_eq!(n, 3000);
        let mut c = search(&root, "unused", Files::new());
        c.filters = Filters::compile(&json!({}), "😀\n尾部").unwrap();
        let p = page(&mut c, &root, 0);
        assert_eq!(p["items"][0]["endLine"], 2);
        assert_eq!(p["partial"], false);
    }
}
