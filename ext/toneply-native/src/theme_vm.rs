//! Each theme or music source runs on its own thread in bare QuickJS. Only
//! code and bounded JSON strings cross the boundary. No host values, callbacks,
//! module loaders, NSH globals or QuickJS standard-library bindings enter it.

use nsh_core::element::{JsError, Local, System, module};
use rquickjs::{Context, Function, Persistent, Runtime, context::intrinsic};
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, SemaphorePermit, oneshot};

const MAX_SOURCE: usize = 256 * 1024;
const MAX_JSON: usize = 128 * 1024;
const HEAP: usize = 8 * 1024 * 1024;
const STACK: usize = 256 * 1024;
const LOAD_TIME: Duration = Duration::from_millis(100);
const RENDER_TIME: Duration = Duration::from_millis(20);
const MAX_VMS: usize = 8;
const MAX_SOURCE_VMS: usize = 6;
// A close frees its handle immediately. The old thread retains its slot until
// QuickJS has been destroyed. Bound both live handles and actual workers so
// rapid switching never builds up a queue or exceeds the memory budget.
static HANDLES: Semaphore = Semaphore::const_new(MAX_VMS);
static SLOTS: Semaphore = Semaphore::const_new(MAX_VMS);
// A search can activate several providers. Neither their active instances
// nor their retiring worker threads may consume a theme's quota.
static SOURCE_HANDLES: Semaphore = Semaphore::const_new(MAX_SOURCE_VMS);
static SOURCE_SLOTS: Semaphore = Semaphore::const_new(MAX_SOURCE_VMS);

/// Owns this host’s isolated themes and music sources.
#[module]
pub struct ThemeVm;

#[module]
impl ThemeVm {
    /// Creates a private runtime for a synchronous JSON renderer.
    pub async fn open(source: String, sys: System) -> Result<String, JsError> {
        Worker::open(source, sys, &HANDLES, &SLOTS, "toneply-theme").await
    }

    /// Creates a private music source in a separate worker quota.
    pub async fn open_source(source: String, sys: System) -> Result<String, JsError> {
        Worker::open(
            source,
            sys,
            &SOURCE_HANDLES,
            &SOURCE_SLOTS,
            "toneply-source",
        )
        .await
    }

    /// Sends one JSON request. Concurrent calls and failed renders retire the instance.
    pub async fn call(id: String, request: String, sys: System) -> Result<String, JsError> {
        let instances = sys.locals.get::<Instances>();
        let pending = instances.pending(&id);
        if request.len() > MAX_JSON {
            return Err(limit());
        }
        let (reply, result) = oneshot::channel();
        {
            let mut workers = instances.0.borrow_mut();
            let worker = workers.get_mut(&id).ok_or_else(closed)?;
            if worker.busy {
                return Err(
                    JsError::Error("Theme is already rendering".into()).with_code("ERR_THEME_BUSY")
                );
            }
            worker.busy = true;
            worker
                .requests
                .try_send((request, reply))
                .map_err(|_| closed())?;
        }
        pending.wait(result, RENDER_TIME).await
    }

    /// Interrupts an active render and releases the instance. Idempotent.
    pub fn close(id: String, sys: System) {
        sys.locals.get::<Instances>().0.borrow_mut().remove(&id);
    }
}

type Reply<T> = oneshot::Sender<Result<T, JsError>>;
type Request = (String, Reply<String>);

struct Worker {
    _handle: SemaphorePermit<'static>,
    requests: SyncSender<Request>,
    stop: Arc<AtomicBool>,
    busy: bool,
}

impl Worker {
    async fn open(
        source: String,
        sys: System,
        handles: &'static Semaphore,
        slots: &'static Semaphore,
        thread_name: &'static str,
    ) -> Result<String, JsError> {
        if source.len() > MAX_SOURCE {
            return Err(limit());
        }
        let handle = handles.try_acquire().map_err(|_| limit())?;
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(|_| failed())?;
        let id = format!("{:032x}", u128::from_le_bytes(random));
        let instances = sys.locals.get::<Instances>();
        let (requests, inbox) = sync_channel(1);
        let (ready, result) = oneshot::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let worker = Worker {
            _handle: handle,
            requests,
            stop: stop.clone(),
            busy: true,
        };
        instances.0.borrow_mut().insert(id.clone(), worker);
        let pending = instances.pending(&id);
        let slot = tokio::time::timeout(RENDER_TIME, slots.acquire())
            .await
            .map_err(|_| limit())?
            .map_err(|_| failed())?;
        if stop.load(Ordering::Relaxed) {
            return Err(closed());
        }
        thread::Builder::new()
            .name(thread_name.into())
            .stack_size(2 * 1024 * 1024)
            .spawn(move || {
                let _slot = slot;
                serve(source, stop, ready, inbox);
            })
            .map_err(|_| failed())?;
        pending.wait(result, LOAD_TIME).await?;
        Ok(id)
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        // Dropping the only sender also wakes an idle worker. Never join on the UI thread.
    }
}

#[derive(Default)]
struct Instances(RefCell<HashMap<String, Worker>>);

impl Local for Instances {
    fn close(&self) {
        self.0.borrow_mut().clear();
    }
}

impl Instances {
    fn pending<'a>(&'a self, id: &'a str) -> Pending<'a> {
        Pending {
            instances: self,
            id,
            done: false,
        }
    }
}

// Dropping a host future (including a cancelled open) must retire its worker.
// Keep no borrow across an await so close() can always interrupt a render.
struct Pending<'a> {
    instances: &'a Instances,
    id: &'a str,
    done: bool,
}

impl Pending<'_> {
    async fn wait<T>(
        mut self,
        reply: oneshot::Receiver<Result<T, JsError>>,
        budget: Duration,
    ) -> Result<T, JsError> {
        // Also bound host wait time if QuickJS is in native code between interrupt polls.
        let value = tokio::time::timeout(budget, reply)
            .await
            .map_err(|_| timeout())?
            .map_err(|_| failed())??;
        let mut workers = self.instances.0.borrow_mut();
        workers.get_mut(self.id).ok_or_else(closed)?.busy = false;
        self.done = true;
        Ok(value)
    }
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if !self.done {
            self.instances.0.borrow_mut().remove(self.id);
        }
    }
}

fn serve(source: String, stop: Arc<AtomicBool>, ready: Reply<()>, inbox: Receiver<Request>) {
    let guest = match Guest::new(source, stop) {
        Ok(guest) => guest,
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    };
    if ready.send(Ok(())).is_err() {
        return;
    }
    for (request, reply) in inbox {
        let result = guest.render(&request);
        let failed = result.is_err();
        if reply.send(result).is_err() || failed {
            break;
        }
    }
}

// The compiler is needed for the initial source expression only. There are
// several function constructors, including ones reached via a prototype.
const HARDEN: &str = r#"
    for (const fn of [function(){}, function*(){}, async function(){}, async function*(){}]) {
        Object.defineProperty(Object.getPrototypeOf(fn), "constructor", {
            value: undefined, writable: false, configurable: false
        });
    }
    delete globalThis.Function;
    delete globalThis.eval;
    delete globalThis.queueMicrotask;
"#;

struct Guest {
    // Must drop the persistent function before its owning context and runtime.
    renderer: Persistent<Function<'static>>,
    context: Context,
    stop: Arc<AtomicBool>,
}

impl Guest {
    fn new(source: String, stop: Arc<AtomicBool>) -> Result<Self, JsError> {
        let runtime = Runtime::new().map_err(|_| failed())?;
        runtime.set_memory_limit(HEAP);
        runtime.set_max_stack_size(STACK);
        let context = Context::custom::<(
            intrinsic::Eval,
            intrinsic::RegExp,
            intrinsic::Json,
            intrinsic::MapSet,
            intrinsic::Promise,
        )>(&runtime)
        .map_err(|_| failed())?;
        let renderer = execute(&runtime, &stop, LOAD_TIME, || {
            context.with(|ctx| {
                ctx.eval::<(), _>(HARDEN).map_err(|_| failed())?;
                let render: Function = ctx.eval(format!("({source}\n)")).map_err(|_| failed())?;
                Ok(Persistent::save(&ctx, render))
            })
        })?;
        Ok(Self {
            renderer,
            context,
            stop,
        })
    }

    fn render(&self, request: &str) -> Result<String, JsError> {
        validate_json(request)?;
        execute(self.context.runtime(), &self.stop, RENDER_TIME, || {
            self.context.with(|ctx| {
                let render = self.renderer.clone().restore(&ctx).map_err(|_| failed())?;
                let value: rquickjs::String = render.call((request,)).map_err(|_| failed())?;
                // Measure in QuickJS before copying an untrusted string into Rust.
                // Use the UTF-8 checked conversion for unpaired UTF-16 surrogates.
                if value.clone().to_cstring().map_err(|_| failed())?.len() > MAX_JSON {
                    return Err(limit());
                }
                let json = value.to_string().map_err(|_| failed())?;
                validate_json(&json)?;
                Ok(json)
            })
        })
    }
}

fn execute<T>(
    runtime: &Runtime,
    stop: &Arc<AtomicBool>,
    budget: Duration,
    run: impl FnOnce() -> Result<T, JsError>,
) -> Result<T, JsError> {
    if stop.load(Ordering::Relaxed) {
        return Err(closed());
    }
    let deadline = Instant::now() + budget;
    let cancel = stop.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || {
        cancel.load(Ordering::Relaxed) || Instant::now() >= deadline
    })));
    let result = run();
    if stop.load(Ordering::Relaxed) {
        return Err(closed());
    }
    if Instant::now() >= deadline {
        return Err(timeout());
    }
    // Never drain promises or dynamic imports, or let them accumulate between calls.
    if runtime.is_job_pending() {
        return Err(failed());
    }
    result
}

fn validate_json(json: &str) -> Result<(), JsError> {
    serde_json::from_str::<serde_json::Value>(json)
        .map(|_| ())
        .map_err(|_| JsError::Type("Invalid theme JSON".into()).with_code("ERR_THEME_JSON"))
}

fn failed() -> JsError {
    // Guest exceptions may themselves have hostile getters and carry private state.
    JsError::Error("The theme could not run".into()).with_code("ERR_THEME_VM")
}

fn closed() -> JsError {
    JsError::Error("The theme is closed".into()).with_code("ERR_THEME_CLOSED")
}

fn timeout() -> JsError {
    JsError::Error("Theme execution timed out".into()).with_code("ERR_THEME_TIMEOUT")
}

fn limit() -> JsError {
    JsError::Range("Theme resource limit exceeded".into()).with_code("ERR_THEME_LIMIT")
}

#[cfg(test)]
mod tests;
