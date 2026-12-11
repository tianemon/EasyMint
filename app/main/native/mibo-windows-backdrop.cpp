// A composition visual, not a window-wide DWM backdrop. The clip and opacity
// apply only to this behind-the-web layer; no pixels are read from the desktop.
#define NOMINMAX
#include <windows.h>
#include <dwmapi.h>
#include <dispatcherqueue.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.UI.Composition.h>
#include <winrt/Windows.UI.Composition.Desktop.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <windows.ui.composition.interop.h>
#include <algorithm>
#include <memory>
using namespace winrt;
using namespace Windows::UI::Composition;
using namespace Windows::UI::Composition::Desktop;

struct Backdrop {
    Compositor compositor;
    DesktopWindowTarget target{nullptr};
    ContainerVisual root{nullptr};
    CompositionRoundedRectangleGeometry shape{nullptr};
    SpriteVisual sprite{nullptr};
    HWND hwnd{};
    SIZE size{};
    UINT dpi{};
};

// The queue is shared by this DLL's targets on the Electron browser thread.
// Keep it alive for the process, without shutting down an Electron-owned queue.
static auto ownedQueue() {
    struct State { Windows::System::DispatcherQueueController queue{nullptr}; };
    static auto* state = new State;
    return &state->queue;
}

static bool fit(Backdrop& layer) {
    RECT bounds{};
    if (!GetClientRect(layer.hwnd, &bounds)) return false;
    const SIZE size{bounds.right - bounds.left, bounds.bottom - bounds.top};
    const UINT dpi = GetDpiForWindow(layer.hwnd);
    if (!dpi || size.cx <= 0 || size.cy <= 0) return false;
    if (layer.size.cx == size.cx && layer.size.cy == size.cy && layer.dpi == dpi) return true;
    layer.size = size;
    layer.dpi = dpi;
    const float w = static_cast<float>(size.cx), h = static_cast<float>(size.cy);
    const float r = std::min(std::min(w, h) / 2.0f, 16.0f * dpi / 96.0f);
    layer.root.Size({w, h});
    layer.shape.Size({w, h});
    layer.shape.CornerRadius({r, r});
    layer.sprite.Size({w, h});
    return true;
}

extern "C" __declspec(dllexport) void* em_mibo_backdrop_attach(uintptr_t ptr) noexcept {
    try {
        const auto hwnd = reinterpret_cast<HWND>(ptr);
        if (!IsWindow(hwnd)) return nullptr;
        // System transparency settings take precedence over the optional effect.
        if (!Windows::UI::ViewManagement::UISettings().AdvancedEffectsEnabled()) return nullptr;
        if (!Windows::System::DispatcherQueue::GetForCurrentThread()) {
            auto* queue = ownedQueue();
            DispatcherQueueOptions opts{sizeof(opts), DQTYPE_THREAD_CURRENT, DQTAT_COM_NONE};
            check_hresult(CreateDispatcherQueueController(opts,
                reinterpret_cast<ABI::Windows::System::IDispatcherQueueController**>(put_abi(*queue))));
        }
        BOOL enabled = TRUE;
        check_hresult(DwmSetWindowAttribute(hwnd, DWMWA_USE_HOSTBACKDROPBRUSH, &enabled, sizeof(enabled)));
        auto layer = std::make_unique<Backdrop>();
        layer->hwnd = hwnd;
        auto& c = layer->compositor;
        check_hresult(c.as<ABI::Windows::UI::Composition::Desktop::ICompositorDesktopInterop>()->CreateDesktopWindowTarget(
            hwnd, FALSE, reinterpret_cast<ABI::Windows::UI::Composition::Desktop::IDesktopWindowTarget**>(put_abi(layer->target))));
        layer->root = c.CreateContainerVisual();
        layer->shape = c.CreateRoundedRectangleGeometry();
        layer->root.Clip(c.CreateGeometricClip(layer->shape));
        layer->sprite = c.CreateSpriteVisual();
        layer->sprite.Brush(c.CreateHostBackdropBrush());
        // Keep almost all backdrop pixels filtered; a small direct mix restores edge detail.
        layer->sprite.Opacity(0.96f);
        layer->root.Children().InsertAtTop(layer->sprite);
        if (!fit(*layer)) return nullptr;
        layer->target.Root(layer->root);
        return layer.release();
    } catch (...) { return nullptr; }
}

extern "C" __declspec(dllexport) void em_mibo_backdrop_fit(void* raw) noexcept {
    if (auto* layer = static_cast<Backdrop*>(raw)) {
        try { fit(*layer); } catch (...) {}
    }
}

extern "C" __declspec(dllexport) void em_mibo_backdrop_release(void* raw) noexcept {
    delete static_cast<Backdrop*>(raw);
}
