#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <node_api.h>
#include <cstring>

// Keep the Chromium content in the effect's content hierarchy. A separate
// glass sibling does not get AppKit's content treatment or z-order guarantee.
static void PinToEdges(NSView* inner, NSView* outer) {
  inner.translatesAutoresizingMaskIntoConstraints = NO;
  [NSLayoutConstraint activateConstraints:@[
    [inner.leadingAnchor constraintEqualToAnchor:outer.leadingAnchor],
    [inner.trailingAnchor constraintEqualToAnchor:outer.trailingAnchor],
    [inner.topAnchor constraintEqualToAnchor:outer.topAnchor],
    [inner.bottomAnchor constraintEqualToAnchor:outer.bottomAnchor],
  ]];
}

static bool Install(NSView* handle) {
  NSWindow* window = handle.window;
  NSView* web = window.contentView;
  if (!web) return false;

  NSRect windowFrame = window.frame;
  NSRect bounds = web.bounds;
  NSRect originalFrame = web.frame;
  NSView* root = [[NSView alloc] initWithFrame:originalFrame];
  NSView* content = [[NSView alloc] initWithFrame:bounds];
  NSVisualEffectView* field = [[NSVisualEffectView alloc] initWithFrame:NSZeroRect];
  field.material = NSVisualEffectMaterialPopover;
  field.blendingMode = NSVisualEffectBlendingModeWithinWindow;
  field.state = NSVisualEffectStateActive;
  field.wantsLayer = YES;
  field.layer.cornerRadius = 20;
  field.layer.masksToBounds = YES;

  NSView* shell = nil;
#if __has_include(<AppKit/NSGlassEffectView.h>)
  if (@available(macOS 26.0, *)) {
    NSGlassEffectView* glass = [[NSGlassEffectView alloc] initWithFrame:bounds];
    glass.style = NSGlassEffectViewStyleRegular;
    glass.cornerRadius = 16;
    glass.contentView = content;
    shell = glass;
  }
#endif
  if (!shell) {
    NSVisualEffectView* fallback = [[NSVisualEffectView alloc] initWithFrame:bounds];
    fallback.material = NSVisualEffectMaterialPopover;
    fallback.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    fallback.state = NSVisualEffectStateActive;
    fallback.wantsLayer = YES;
    fallback.layer.cornerRadius = 16;
    fallback.layer.masksToBounds = YES;
    shell = fallback;
    [shell addSubview:content];
  }
  window.contentView = root;
  window.styleMask |= NSWindowStyleMaskFullSizeContentView;
  [root addSubview:shell];
  PinToEdges(shell, root);
  PinToEdges(content, shell);
  [content addSubview:field];
  [content addSubview:web positioned:NSWindowAbove relativeTo:field];
  PinToEdges(web, content);

  // Same geometry as the renderer form (including its transparent 1px border).
  field.translatesAutoresizingMaskIntoConstraints = NO;
  [NSLayoutConstraint activateConstraints:@[
    [field.leadingAnchor constraintEqualToAnchor:content.leadingAnchor constant:13],
    [field.trailingAnchor constraintEqualToAnchor:content.trailingAnchor constant:-13],
    [field.bottomAnchor constraintEqualToAnchor:content.bottomAnchor constant:-11],
    [field.heightAnchor constraintEqualToConstant:40],
  ]];
  // Replacing the content view can temporarily subtract the title-bar inset.
  [window setFrame:windowFrame display:NO];
  [root layoutSubtreeIfNeeded];
  return true;
}

static napi_value Apply(napi_env env, napi_callback_info info) {
  size_t count = 1, length = 0;
  napi_value arg, value;
  void* bytes = nullptr;
  bool installed = false;
  if ([NSThread isMainThread] && napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) == napi_ok
      && count == 1 && napi_get_buffer_info(env, arg, &bytes, &length) == napi_ok
      && length == sizeof(void*)) {
    void* pointer = nullptr;
    std::memcpy(&pointer, bytes, length);
    if (pointer) installed = Install((__bridge NSView*)pointer);
  }
  napi_get_boolean(env, installed, &value);
  return value;
}

NAPI_MODULE_INIT() {
  napi_value apply;
  napi_create_function(env, "apply", NAPI_AUTO_LENGTH, Apply, nullptr, &apply);
  napi_set_named_property(env, exports, "apply", apply);
  return exports;
}
