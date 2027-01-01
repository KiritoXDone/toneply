use super::*;
use std::{
    future::Future,
    sync::Mutex,
    task::{Context as TaskContext, Waker},
};

// Serialize the process-wide quota tests and check that every worker exits,
// including those retired by a host timeout before the interpreter unwound.
fn run(test: impl Future<Output = ()>) {
    static SERIAL: Mutex<()> = Mutex::new(());
    let _guard = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap()
        .block_on(async {
            test.await;
            drained().await;
        });
}

async fn drained() {
    assert_eq!(HANDLES.available_permits(), MAX_VMS);
    let _all = tokio::time::timeout(Duration::from_secs(2), SLOTS.acquire_many(MAX_VMS as u32))
        .await
        .expect("theme worker did not exit")
        .unwrap();
    assert_eq!(SOURCE_HANDLES.available_permits(), MAX_SOURCE_VMS);
    let _sources = tokio::time::timeout(
        Duration::from_secs(2),
        SOURCE_SLOTS.acquire_many(MAX_SOURCE_VMS as u32),
    )
    .await
    .expect("source worker did not exit")
    .unwrap();
}

async fn open(sys: &System, source: &str) -> String {
    ThemeVm::open(source.into(), sys.clone()).await.unwrap()
}

async fn call(sys: &System, id: &str, json: &str) -> Result<String, JsError> {
    ThemeVm::call(id.into(), json.into(), sys.clone()).await
}

#[test]
fn isolates_closures_prototypes_and_host_handles() {
    run(async {
        let host = System::default();
        let other = System::default();
        let first = open(
            &host,
            r#"(() => {
            let count = 0;
            Object.prototype.theme = 42;
            return text => JSON.stringify([++count, JSON.parse(text).name, ({}).theme])
        })()"#,
        )
        .await;
        let second = open(&host, "() => JSON.stringify([({}).theme])").await;
        assert_ne!(first, second);
        let json = r#"{"name":"风🌊"}"#;
        assert_eq!(call(&host, &first, json).await.unwrap(), r#"[1,"风🌊",42]"#);
        assert_eq!(call(&host, &second, "{}").await.unwrap(), "[null]");
        assert_eq!(call(&other, &first, json).await, Err(closed()));
        ThemeVm::close(first.clone(), other);
        assert_eq!(call(&host, &first, json).await.unwrap(), r#"[2,"风🌊",42]"#);
        ThemeVm::close(first.clone(), host.clone());
        ThemeVm::close(first.clone(), host.clone());
        assert_eq!(call(&host, &first, json).await, Err(closed()));
        assert_eq!(call(&host, &second, "{}").await.unwrap(), "[null]");
        host.locals.close_all();
        assert_eq!(call(&host, &second, "{}").await, Err(closed()));
    });
}

#[test]
fn has_no_host_bindings_dynamic_code_or_job_runner() {
    run(async {
        let host = System::default();
        let id = open(
            &host,
            r#"() => JSON.stringify([
            "nsh", "ThemeVm", "nativeModule", "require", "module", "process", "Buffer",
            "fetch", "WebSocket", "XMLHttpRequest", "localStorage", "navigator",
            "document", "window", "console", "std", "os", "fs", "Deno", "Bun",
            "setInterval", "setTimeout", "queueMicrotask", "Worker", "WebAssembly",
            "Atomics", "SharedArrayBuffer", "performance", "Date", "eval", "Function"
        ].filter(k => k in globalThis).concat(
            [function(){}, function*(){}, async function(){}, async function*(){}]
                .filter(f => f.constructor !== undefined).map(() => "constructor")
        ))"#,
        )
        .await;
        assert_eq!(call(&host, &id, "null").await.unwrap(), "[]");
        for source in [
            "() => { import('toneply-native'); return '0' }",
            "() => { Promise.resolve().then(() => { while (true) {} }); return '0' }",
            "async () => '0'",
            "() => ({ toString() { return '0' } })",
        ] {
            let id = open(&host, source).await;
            assert_eq!(call(&host, &id, "null").await, Err(failed()), "{source}");
            assert_eq!(call(&host, &id, "null").await, Err(closed()));
        }
        assert!(
            ThemeVm::open("import('nsh'), ()=>'0'".into(), host)
                .await
                .is_err()
        );
    });
}

#[test]
fn interrupts_loops_during_load_and_render_and_recovers() {
    run(async {
        let host = System::default();
        assert_eq!(
            ThemeVm::open("(() => { while(true) {} })()".into(), host.clone()).await,
            Err(timeout())
        );
        drained().await;
        let id = open(&host, "() => { try { for (;;) {} } catch { return '1' } }").await;
        assert_eq!(call(&host, &id, "{}").await, Err(timeout()));
        assert_eq!(call(&host, &id, "{}").await, Err(closed()));
        drained().await;
        let id = open(&host, "json => json").await;
        assert_eq!(call(&host, &id, "{}").await.unwrap(), "{}");
    });
}

#[test]
fn limits_memory_recursion_and_exception_handling() {
    run(async {
        let host = System::default();
        for source in [
            "() => 'x'.repeat(16 * 1024 * 1024)",
            "() => { function f() { return 1 + f() } return String(f()) }",
            "() => { throw { get message() { for(;;) {} } } }",
        ] {
            let id = open(&host, source).await;
            assert_eq!(call(&host, &id, "{}").await, Err(failed()), "{source}");
            assert_eq!(call(&host, &id, "{}").await, Err(closed()));
        }
        assert!(ThemeVm::open("(".into(), host.clone()).await.is_err());
        assert!(ThemeVm::open("42".into(), host).await.is_err());
    });
}

#[test]
fn limits_utf8_bytes_and_validates_both_directions() {
    run(async {
        let host = System::default();
        let source = format!("x=>x{}", " ".repeat(MAX_SOURCE - 4));
        assert_eq!(
            ThemeVm::open(format!("{source} "), host.clone()).await,
            Err(limit())
        );
        let id = open(&host, &source).await;
        let json = format!("\"{}\"", "é".repeat((MAX_JSON - 2) / 2));
        assert_eq!(call(&host, &id, &json).await.as_ref().unwrap(), &json);
        assert_eq!(call(&host, &id, &format!("{json} ")).await, Err(limit()));
        assert_eq!(call(&host, &id, "0").await, Err(closed()));
        let id = open(&host, "()=>JSON.stringify('é'.repeat(65536))").await;
        assert_eq!(call(&host, &id, "0").await, Err(limit()));
        let id = open(&host, "()=>'0'").await;
        assert_eq!(
            call(&host, &id, "{").await.unwrap_err().code(),
            Some("ERR_THEME_JSON")
        );
        let id = open(&host, "()=>'{'").await;
        assert_eq!(
            call(&host, &id, "0").await.unwrap_err().code(),
            Some("ERR_THEME_JSON")
        );
        let id = open(&host, "()=>'['.repeat(30000)+'0'+']'.repeat(30000)").await;
        assert_eq!(
            call(&host, &id, "0").await.unwrap_err().code(),
            Some("ERR_THEME_JSON")
        );
        let id = open(&host, r#"() => '"\ud800"'"#).await;
        assert!(call(&host, &id, "0").await.is_err());
    });
}

#[test]
fn reentry_close_and_cancel_do_not_leave_live_or_queued_work() {
    run(async {
        let host = System::default();
        let mut cx = TaskContext::from_waker(Waker::noop());
        for action in ["reenter", "close", "teardown", "cancel"] {
            let id = open(&host, "()=>{ for (;;) {} }").await;
            let mut first = Box::pin(call(&host, &id, "0"));
            assert!(first.as_mut().poll(&mut cx).is_pending());
            match action {
                "reenter" => assert_eq!(
                    call(&host, &id, "1").await.unwrap_err().code(),
                    Some("ERR_THEME_BUSY")
                ),
                "close" => ThemeVm::close(id.clone(), host.clone()),
                "teardown" => host.locals.close_all(),
                _ => {}
            }
            if action == "cancel" {
                drop(first);
            } else {
                assert!(first.await.is_err());
            }
            assert_eq!(call(&host, &id, "2").await, Err(closed()));
            drained().await;
        }
        let mut loading = Box::pin(ThemeVm::open("(()=>{for(;;){}})()".into(), host.clone()));
        assert!(loading.as_mut().poll(&mut cx).is_pending());
        drop(loading);
        assert!(host.locals.get::<Instances>().0.borrow().is_empty());
    });
}

#[test]
fn counts_all_hosts_and_returns_quota_after_close() {
    run(async {
        let host = System::default();
        let other = System::default();
        for _ in 1..MAX_VMS {
            open(&host, "x=>x").await;
        }
        let mut current = open(&host, "x=>x").await;
        assert_eq!(
            ThemeVm::open("x=>x".into(), other.clone()).await,
            Err(limit())
        );
        for _ in 0..MAX_VMS {
            ThemeVm::close(current, host.clone());
            current = open(&host, "x=>x").await;
        }
        assert_eq!(call(&host, &current, "1").await.unwrap(), "1");
        host.locals.close_all();
        drained().await;
        open(&other, "x=>x").await;
    });
}

#[test]
fn bounds_replacements_while_old_workers_finish() {
    run(async {
        let host = System::default();
        let mut cx = TaskContext::from_waker(Waker::noop());
        let old = SLOTS.try_acquire_many(MAX_VMS as u32).unwrap();
        let mut loading = Box::pin(ThemeVm::open("x=>x".into(), host.clone()));
        assert!(loading.as_mut().poll(&mut cx).is_pending());
        host.locals.close_all();
        drop(old);
        assert_eq!(loading.await, Err(closed()));
        assert_eq!(SLOTS.available_permits(), MAX_VMS);
    });
}

#[test]
fn discards_a_finished_reply_after_close() {
    run(async {
        let host = System::default();
        let id = open(&host, "x=>x").await;
        let instances = host.locals.get::<Instances>();
        let pending = instances.pending(&id);
        let (reply, result) = oneshot::channel();
        reply.send(Ok("0")).unwrap();
        ThemeVm::close(id.clone(), host);
        assert_eq!(pending.wait(result, RENDER_TIME).await, Err(closed()));
    });
}

#[test]
fn source_workers_have_a_separate_quota_from_themes() {
    run(async {
        let host = System::default();
        let source = || ThemeVm::open_source("text => text".into(), host.clone());
        let first = source().await.unwrap();
        for _ in 1..MAX_SOURCE_VMS {
            source().await.unwrap();
        }
        assert_eq!(source().await, Err(limit()));
        let theme = open(&host, "text => text").await;
        for _ in 1..MAX_VMS {
            open(&host, "text => text").await;
        }
        assert_eq!(
            ThemeVm::open("text => text".into(), host.clone()).await,
            Err(limit())
        );
        ThemeVm::close(first, host.clone());
        let next = source().await.unwrap();
        assert_eq!(call(&host, &next, "1").await.unwrap(), "1");
        assert_eq!(call(&host, &theme, "2").await.unwrap(), "2");
        host.locals.close_all();
    });
}
