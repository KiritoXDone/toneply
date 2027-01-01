#import <AppKit/AppKit.h>
#include <libproc.h>
#include <mach/mach_time.h>

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 2) return 2;
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]] isDirectory:YES];
    NSString *bundleID = [NSBundle bundleWithURL:url].bundleIdentifier;
    if (![bundleID isEqualToString:@"io.github.kiritoxdone.toneply"] ||
        [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleID].count != 0) return 3;
    NSWorkspaceOpenConfiguration *cfg = NSWorkspaceOpenConfiguration.configuration;
    cfg.activates = NO;
    cfg.hides = YES;
    cfg.createsNewApplicationInstance = YES;
    cfg.addsToRecentItems = NO;
    [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:cfg completionHandler:^(NSRunningApplication *app,NSError *error) {
      if (!app || error || ![app.bundleURL.path isEqualToString:url.path]) {
        NSLog(@"Unable to start local test: %@", error);
        exit(4);
      }
      dispatch_async(dispatch_get_main_queue(), ^{
        mach_timebase_info_data_t tb;
        mach_timebase_info(&tb);
        __block int n = 0;
        double startTime = NSProcessInfo.processInfo.systemUptime;
        puts("elapsed_s,hidden,footprint_bytes,rss_bytes,cpu_s,idle_wakeups,interrupt_wakeups");
        [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer) {
          struct rusage_info_v2 r = {0};
          if (app.terminated || proc_pid_rusage(app.processIdentifier, RUSAGE_INFO_V2, (rusage_info_t *)&r) != 0) {
            if(!app.terminated) [app terminate];
            exit(5);
          }
          double cpu = (r.ri_user_time+r.ri_system_time) * 1e-9 * tb.numer / tb.denom;
          printf("%.4f,%d,%llu,%llu,%.9f,%llu,%llu\n", NSProcessInfo.processInfo.systemUptime-startTime, (int)app.hidden,
                 r.ri_phys_footprint, r.ri_resident_size, cpu, r.ri_pkg_idle_wkups, r.ri_interrupt_wkups);
          fflush(stdout);
          if (++n >= 75 || (!app.hidden && n>3)) {
            [timer invalidate];
            [app terminate];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
              exit(app.terminated ? 0 : 6);
            });
          }
        }];
      });
    }];
    [NSRunLoop.mainRunLoop run];
  }
  return 0;
}
