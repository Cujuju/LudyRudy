//! Runs Tokio futures beside GPUI's executors. The published bridge crate only supports gpui 0.2.

use std::{
    pin::Pin,
    task::{Context, Poll},
};

use gpui::{App, Global, Task};
use tokio::{
    runtime::{Builder, Runtime},
    task::{JoinError, JoinHandle},
};

/// The engine waits on I/O and has its own capture threads, so it needs few workers.
const WORKERS: usize = 2;

struct TokioBridge(Option<Runtime>);

impl Global for TokioBridge {}

impl Drop for TokioBridge {
    fn drop(&mut self) {
        // The default drop waits for blocking work, which would hold up quitting.
        if let Some(runtime) = self.0.take() {
            runtime.shutdown_background();
        }
    }
}

/// Dropping the GPUI task cancels the Tokio one, as with GPUI's own tasks.
struct AbortOnDrop<R>(JoinHandle<R>);

impl<R> Future for AbortOnDrop<R> {
    type Output = Result<R, JoinError>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        Pin::new(&mut self.0).poll(cx)
    }
}

impl<R> Drop for AbortOnDrop<R> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub fn init(cx: &mut App) -> std::io::Result<()> {
    let runtime = Builder::new_multi_thread()
        .worker_threads(WORKERS)
        .enable_all()
        .build()?;
    cx.set_global(TokioBridge(Some(runtime)));
    Ok(())
}

pub fn spawn<R: Send + 'static>(
    cx: &App,
    future: impl Future<Output = R> + Send + 'static,
) -> Task<Result<R, JoinError>> {
    let runtime = cx
        .global::<TokioBridge>()
        .0
        .as_ref()
        .expect("the runtime lives until the app drops");
    let work = AbortOnDrop(runtime.spawn(future));
    cx.background_executor().spawn(work)
}
