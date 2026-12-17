// 独立进程占用一个按键，运行实际检测工具，再释放并复查。
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>

static BOOL expectResult(NSString *executable, NSString *expected) {
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:executable];
    NSPipe *output = [NSPipe pipe];
    task.standardOutput = output;
    if (![task launchAndReturnError:nil]) return NO;
    [task waitUntilExit];
    NSString *actual = [[NSString alloc] initWithData:output.fileHandleForReading.readDataToEndOfFile
                                             encoding:NSUTF8StringEncoding];
    printf("预期 %s，实际 %s", expected.UTF8String, actual.UTF8String);
    return task.terminationStatus == 0 && [actual isEqualToString:[expected stringByAppendingString:@"\n"]];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        [NSApplication sharedApplication];
        NSString *path = @(argv[1]);
        if (!expectResult(path, @"clear clear")) {
            fprintf(stderr, "请在两个组合键均空闲时运行。\n");
            return 2;
        }
        for (UInt32 key = 0; key < 2; key++) {
            EventHotKeyRef ref = NULL;
            EventHotKeyID id = {'Test', key};
            OSStatus status = RegisterEventHotKey(key ? kVK_ANSI_R : kVK_ANSI_S,
                cmdKey | shiftKey, id, GetApplicationEventTarget(), kEventHotKeyExclusive, &ref);
            if (status != noErr) return 2;
            BOOL ok = expectResult(path, key ? @"clear occupied" : @"occupied clear");
            if (UnregisterEventHotKey(ref) != noErr || !ok) return 1;
        }
        return expectResult(path, @"clear clear") ? 0 : 1;
    }
}
