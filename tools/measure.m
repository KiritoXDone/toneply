// xcrun clang -O2 -fobjc-arc -fblocks -framework AppKit tools/measure.m -o .nsh/measure
// .nsh/measure "$PWD/.nsh/bench/flac/ToneplyBench.app" background 247 trial > run.csv
// python3 tools/summarize.py --warmup 67 --samples 180 run.csv
//
// The CSV covers the new bench and its same-UID descendants. System audio
// and other processes outside this tree are excluded. RSS includes shared pages.
#import <AppKit/AppKit.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <signal.h>
#include <sys/resource.h>
#include <unistd.h>

static NSString *const benchID = @"io.github.kiritoxdone.toneply.bench";
static volatile sig_atomic_t interrupted;
static mach_timebase_info_data_t timebase;
static double tickSeconds;

#ifdef RUSAGE_INFO_V6
typedef struct rusage_info_v6 Usage;
static BOOL energyAvailable;
#else
typedef struct rusage_info_v2 Usage;
#endif
typedef struct {
    pid_t pid, parent;
    Usage usage;
} Reading;

static void stop(int sig) { interrupted = sig; }

static BOOL usage(pid_t pid, Usage *value) {
#ifdef RUSAGE_INFO_V6
    if (proc_pid_rusage(pid, RUSAGE_INFO_V6, (rusage_info_t *)value) == 0) return YES;
    value->ri_energy_nj = 0;
#endif
    return proc_pid_rusage(pid, RUSAGE_INFO_V2, (rusage_info_t *)value) == 0;
}

static double seconds(struct timeval t) { return t.tv_sec + t.tv_usec * 1e-6; }

// Cross-check Mach units against the BSD CPU clock before launching the app.
// Passing raw Apple Silicon ticks off as nanoseconds substantially understates CPU.
static BOOL calibrate(void) {
    if (mach_timebase_info(&timebase) != KERN_SUCCESS || !timebase.numer || !timebase.denom)
        return NO;
    tickSeconds = 1e-9 * timebase.numer / timebase.denom;
    Usage first = {}, last = {};
    struct rusage a, b;
    if (getrusage(RUSAGE_SELF, &a) || !usage(getpid(), &first)) return NO;
    uint64_t start = mach_absolute_time();
    while ((mach_absolute_time() - start) * tickSeconds < 0.025) {}
    if (!usage(getpid(), &last) || getrusage(RUSAGE_SELF, &b)) return NO;
    double machCPU = (last.ri_user_time - first.ri_user_time +
                      last.ri_system_time - first.ri_system_time) * tickSeconds;
    double bsdCPU = seconds(b.ru_utime) + seconds(b.ru_stime) - seconds(a.ru_utime) - seconds(a.ru_stime);
#ifdef RUSAGE_INFO_V6
    energyAvailable = last.ri_energy_nj > first.ri_energy_nj;
    fprintf(stderr, "Per-process energy counter %s\n", energyAvailable ? "advanced" : "unavailable");
#endif
    fprintf(stderr, "Mach timebase %u/%u ns per tick, self CPU %.6f s vs getrusage %.6f s\n",
            timebase.numer, timebase.denom, machCPU, bsdCPU);
    return bsdCPU > 0.001 && fabs(machCPU - bsdCPU) < 0.00025 + bsdCPU * 0.01;
}

static NSString *canonical(NSURL *url) {
    return url.URLByStandardizingPath.URLByResolvingSymlinksInPath.path;
}

static BOOL sameInstance(NSRunningApplication *app, NSBundle *bundle, pid_t pid, uint64_t start) {
    if (!app || app.terminated || pid <= 1 || app.processIdentifier != pid ||
        ![app.bundleIdentifier isEqualToString:benchID] ||
        ![canonical(app.bundleURL) isEqualToString:canonical(bundle.bundleURL)] ||
        ![canonical(app.executableURL) isEqualToString:canonical(bundle.executableURL)]) return NO;
    Usage r = {};
    return usage(pid, &r) && r.ri_proc_start_abstime == start && !r.ri_proc_exit_abstime;
}

// Take a breadth-first process snapshot. Refuse partial trees. If a process was
// reaped during enumeration, retry so its counters do not disappear or count twice.
enum { maxProcesses = 256 };

static int snapshot(Reading *rows, pid_t root, uint64_t start) {
    int count = 1;
    rows[0] = (Reading){ .pid = root };
    for (int i = 0; i < count; i++) {
        Reading *row = &rows[i];
        struct proc_bsdshortinfo info = {};
        if (proc_pidinfo(row->pid, PROC_PIDT_SHORTBSDINFO, 0, &info, sizeof(info)) != sizeof(info) ||
            info.pbsi_uid != getuid() || (i && info.pbsi_ppid != (unsigned)row->parent) ||
            !usage(row->pid, &row->usage) || row->usage.ri_proc_start_abstime < start ||
            (!i && (row->usage.ri_proc_start_abstime != start || row->usage.ri_proc_exit_abstime))) return 0;
        row->parent = (pid_t)info.pbsi_ppid;
        pid_t children[maxProcesses];
        int n = proc_listchildpids(row->pid, children, sizeof(children));
        if (n < 0 || n > maxProcesses - count) return 0;
        for (int j = 0; j < n; j++) {
            if (children[j] <= 1) return 0;
            for (int k = 0; k < count; k++) if (rows[k].pid == children[j]) return 0;
            rows[count++] = (Reading){ .pid = children[j], .parent = row->pid };
        }
    }
    for (int i = 0; i < count; i++) {
        Usage after = {}, *r = &rows[i].usage;
        if (!usage(rows[i].pid, &after) || after.ri_proc_start_abstime != r->ri_proc_start_abstime ||
            after.ri_proc_exit_abstime != r->ri_proc_exit_abstime ||
            after.ri_child_user_time != r->ri_child_user_time ||
            after.ri_child_system_time != r->ri_child_system_time ||
            after.ri_child_pkg_idle_wkups != r->ri_child_pkg_idle_wkups ||
            after.ri_child_interrupt_wkups != r->ri_child_interrupt_wkups) return 0;
    }
    return count;
}

static BOOL writeSample(Reading *rows, int count, const char *scenario, int duration,
                        int tick, double elapsed, double awake, NSRunningApplication *app) {
    for (int i = 0; i < count; i++) {
        const Usage *r = &rows[i].usage;
        uint64_t cpu = r->ri_user_time + r->ri_system_time;
        uint64_t reaped = r->ri_child_user_time + r->ri_child_system_time;
        uint64_t energy = 0;
#ifdef RUSAGE_INFO_V6
        if (energyAvailable) energy = r->ri_energy_nj;
#endif
        // A zombie still carries its last rusage until wait(), but no live address space.
        BOOL zombie = r->ri_proc_exit_abstime != 0;
        printf("%s,%d,%d,%.9f,%.9f,%d,%d,%d,%d,%llu,%d,%d,%llu,%llu,"
               "%llu,%llu,%llu,%llu,%llu,%llu,%u,%u,%.9f,%.9f,%llu\n",
               scenario, duration, tick, elapsed, awake, count, rows[0].pid, rows[i].pid, rows[i].parent,
               r->ri_proc_start_abstime, (int)app.hidden, (int)app.active,
               zombie ? 0ULL : r->ri_phys_footprint, zombie ? 0ULL : r->ri_resident_size,
               cpu, r->ri_pkg_idle_wkups, r->ri_interrupt_wkups, reaped,
               r->ri_child_pkg_idle_wkups, r->ri_child_interrupt_wkups, timebase.numer, timebase.denom,
               cpu * tickSeconds, reaped * tickSeconds, energy);
    }
    return fflush(stdout) == 0 && !ferror(stdout);
}

static int sample(NSRunningApplication *app, NSBundle *bundle, pid_t pid,
                  uint64_t start, const char *scenario, int duration) {
    Reading rows[maxProcesses];
    puts("scenario,planned_s,sample,elapsed_s,awake_s,processes,root_pid,pid,ppid,start_ticks,"
         "hidden,active,footprint_bytes,rss_bytes,cpu_ticks,idle_wakeups,interrupt_wakeups,"
         "reaped_cpu_ticks,reaped_idle_wakeups,reaped_interrupt_wakeups,"
         "timebase_numer,timebase_denom,cpu_s,reaped_cpu_s,energy_nj");
    const uint64_t base = mach_absolute_time(), continuous = mach_continuous_time();
    for (int tick = 0; tick <= duration; tick++) @autoreleasepool {
        uint64_t deadline = base + (uint64_t)llround(tick / tickSeconds);
        while (!interrupted && mach_absolute_time() < deadline) mach_wait_until(deadline);
        if (interrupted) return 128 + interrupted;
        // NSRunningApplication updates its flags on main-run-loop turns.
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0, true);
        if (!sameInstance(app, bundle, pid, start)) {
            fprintf(stderr, "Bench exited or changed identity before sample %d. Discard this run.\n", tick);
            return 5;
        }
        int count = 0;
        for (int tries = 0; !count && tries < 3; tries++) count = snapshot(rows, pid, start);
        double awake = (mach_absolute_time() - base) * tickSeconds;
        double elapsed = (mach_continuous_time() - continuous) * tickSeconds;
        if (!count || fabs(elapsed - awake) > 0.1 || fabs(elapsed - tick) > 0.25) {
            fprintf(stderr, "Incomplete process tree, sleep or late sample at %d. Discard this run.\n", tick);
            return 5;
        }
        if (!writeSample(rows, count, scenario, duration, tick, elapsed, awake, app)) {
            fprintf(stderr, "Cannot write the CSV stream.\n");
            return 5;
        }
    }
    return 0;
}

static BOOL waitFor(BOOL (^ready)(void), double timeout) {
    uint64_t start = mach_continuous_time();
    while (!ready() && (mach_continuous_time() - start) * tickSeconds < timeout) {
        @autoreleasepool { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]]; }
    }
    return ready();
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 4 || argv[1][0] != '/' || !argv[2][0] || strlen(argv[2]) > 64 ||
            strspn(argv[2], "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.") != strlen(argv[2]) ||
            !argv[3][0] || strspn(argv[3], "0123456789") != strlen(argv[3]) ||
            strtol(argv[3], NULL, 10) <= 0 || strtol(argv[3], NULL, 10) >= INT_MAX) {
            fprintf(stderr, "Usage: measure /absolute/path/ToneplyBench.app scenario seconds [bench arguments...]\n");
            return 2;
        }
        NSString *path = [NSString stringWithUTF8String:argv[1]];
        if (!path) return 2;
        NSURL *url = [NSURL fileURLWithPath:path isDirectory:YES].URLByResolvingSymlinksInPath;
        NSBundle *bundle = [NSBundle bundleWithURL:url];
        NSString *expected = [canonical(url) stringByAppendingPathComponent:@"Contents/MacOS/ToneplyBench"];
        if (![url.lastPathComponent isEqualToString:@"ToneplyBench.app"] ||
            ![bundle.bundleIdentifier isEqualToString:benchID] ||
            ![canonical(bundle.executableURL) isEqualToString:expected] ||
            ![NSFileManager.defaultManager isExecutableFileAtPath:expected] ||
            [NSRunningApplication runningApplicationsWithBundleIdentifier:benchID].count) {
            fprintf(stderr, "Expected a standalone ToneplyBench.app with no other bench running.\n");
            return 3;
        }
        NSMutableArray<NSString *> *args = [NSMutableArray array];
        for (int i = 2; i < argc; i++) {
            if (i == 3) continue;
            NSString *arg = [NSString stringWithUTF8String:argv[i]];
            if (!arg) return 2;
            [args addObject:arg];
        }
        if (!calibrate()) {
            fprintf(stderr, "CPU timebase cross-check failed.\n");
            return 3;
        }
        signal(SIGINT, stop);
        signal(SIGTERM, stop);
        signal(SIGHUP, stop);
        signal(SIGPIPE, SIG_IGN);
        NSWorkspaceOpenConfiguration *cfg = NSWorkspaceOpenConfiguration.configuration;
        cfg.arguments = args;
        cfg.activates = cfg.hides = cfg.hidesOthers = cfg.addsToRecentItems = NO;
        cfg.promptsUserIfNeeded = cfg.allowsRunningApplicationSubstitution = NO;
        cfg.createsNewApplicationInstance = YES;
        __block NSRunningApplication *app = nil;
        __block BOOL finished = NO;
        uint64_t before = mach_absolute_time();
        [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:cfg
            completionHandler:^(NSRunningApplication *launched, NSError *error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!error) app = launched;
                    else fprintf(stderr, "Cannot open bench: %s\n", error.localizedDescription.UTF8String);
                    finished = YES;
                });
            }];
        if (!waitFor(^BOOL { return finished; }, 30) || !app) return 4;
        pid_t pid = app.processIdentifier;
        Usage initial = {};
        if (pid <= 1 || !usage(pid, &initial) || initial.ri_proc_start_abstime < before ||
            !sameInstance(app, bundle, pid, initial.ri_proc_start_abstime)) {
            fprintf(stderr, "Cannot establish identity of a newly launched bench. Will not terminate anything.\n");
            return 4;
        }
        fprintf(stderr, "Measuring %s (pid %d) and same-UID descendants only.\n", argv[2], pid);
        BOOL launched = waitFor(^BOOL { return app.finishedLaunching || app.terminated || interrupted; }, 10);
        int result = 4;
        if (launched && app.finishedLaunching)
            result = sample(app, bundle, pid, initial.ri_proc_start_abstime, argv[2], atoi(argv[3]));
        else fprintf(stderr, "Bench did not finish launching. Discard this run.\n");
        if (sameInstance(app, bundle, pid, initial.ri_proc_start_abstime)) {
            [app terminate];
            if (!waitFor(^BOOL { return app.terminated; }, 8)) {
                fprintf(stderr, "Bench did not exit normally. Discard this run. No force quit attempted.\n");
                return 6;
            }
        } else if (!result) {
            fprintf(stderr, "Bench stopped before normal termination. Discard this run.\n");
            return 6;
        }
        return result;
    }
}
