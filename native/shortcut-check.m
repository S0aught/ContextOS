#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>

// 只探测这两个组合键，随即释放。非独占注册可能共存，仍需验证实际响应。
static const char *checkKey(UInt32 key, NSArray *systemKeys) {
    const UInt32 modifiers = cmdKey | shiftKey;
    for (NSDictionary *entry in systemKeys) {
        if ([entry[(__bridge NSString *)kHISymbolicHotKeyEnabled] boolValue] &&
            [entry[(__bridge NSString *)kHISymbolicHotKeyCode] unsignedIntValue] == key &&
            [entry[(__bridge NSString *)kHISymbolicHotKeyModifiers] unsignedIntValue] == modifiers) {
            return "system";
        }
    }
    EventHotKeyRef ref = NULL;
    EventHotKeyID id = {'CtxS', key};
    OSStatus status = RegisterEventHotKey(key, modifiers, id, GetApplicationEventTarget(),
                                          kEventHotKeyExclusive, &ref);
    if (status == eventHotKeyExistsErr) return "occupied";
    if (status != noErr || !ref || UnregisterEventHotKey(ref) != noErr) return "unknown";
    return "clear";
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        CFArrayRef keys = NULL;
        if (CopySymbolicHotKeys(&keys) != noErr || !keys) return 1;
        NSArray *systemKeys = CFBridgingRelease(keys);
        printf("%s %s\n", checkKey(kVK_ANSI_S, systemKeys), checkKey(kVK_ANSI_R, systemKeys));
    }
    return 0;
}
