package em.lens

import android.content.Context
import android.graphics.Shader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.LinearGradient
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.Color
import android.graphics.PorterDuff
import android.view.View
import android.view.ViewTreeObserver
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import android.os.Trace
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class LensModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MintLens")
    View(LensView::class) {
      Prop("freezeSampling") { view: LensView, freeze: Boolean -> view.freezeSampling = freeze }
      Prop("targetTag") { view: LensView, tag: Int? -> view.targetTag = tag }
      Prop("composerOptics") { view: LensView, enabled: Boolean -> view.composerOptics = enabled }
      Prop("composerContour") { view: LensView, enabled: Boolean -> view.composerContour = enabled }
      Prop("selection") { view: LensView, enabled: Boolean -> view.selection = enabled }
      Prop("opticsTheme") { view: LensView, theme: String? -> view.opticsTheme = theme }
      Prop("radius") { view: LensView, radius: Float -> view.setRadiusDp(radius) }
    }
    View(CastShadeView::class) {
      Name("CastShade")
      Prop("radius") { view: CastShadeView, radius: Float -> view.radiusDp = radius }
      Prop("bottomOutset") { view: CastShadeView, outset: Float -> view.bottomOutsetDp = outset }
      Prop("topOutset") { view: CastShadeView, outset: Float -> view.topOutsetDp = outset }
    }
  }
}

class LensView(context: Context, private val lensAppContext: AppContext) : ExpoView(context, lensAppContext) {
  var targetTag: Int? = null
    set(value) { field = value; invalidate() }
  var freezeSampling = false
    set(value) {
      if (field == value) return
      field = value
      if (Build.VERSION.SDK_INT >= 33 && Trace.isEnabled()) {
        Trace.setCounter("EasyMint.settingsBlurFrozen", if (value) 1L else 0L)
      }
      if (!value) invalidate()
    }
  private var configuredWidth = 0
  private var configuredHeight = 0
  private var configuredRadius = -1f
  private var cornerDp = 0f
  private val targetLocation = IntArray(2)
  private val ownLocation = IntArray(2)
  private var sourceNode: RenderNode? = null
  var composerOptics = false
    set(value) {
      if (field == value) return
      field = value
      configuredWidth = 0
      invalidate()
    }
  var composerContour = false
    set(value) {
      if (field == value) return
      field = value
      configuredWidth = 0
      invalidate()
    }
  var selection = false
  // Theme changes refresh the light-only tint; both themes share refraction.
  var opticsTheme: String? = null
    set(value) {
      if (field == value) return
      field = value
      if (!selection && composerOptics) configuredWidth = 0
      selectionX = Float.NaN
      invalidate()
    }
  private var selectionTarget: View? = null
  private var selectionShader: RuntimeShader? = null
  private var selectionX = Float.NaN
  private var selectionY = Float.NaN
  private var selectionWidth = 0f
  private var selectionHeight = 0f
  private val lensToGlobal = Matrix()
  private val targetToGlobal = Matrix()
  private val globalToTarget = Matrix()
  private val bounds = RectF()
  private val selectionFrame = ViewTreeObserver.OnPreDrawListener {
    if (Build.VERSION.SDK_INT >= 33 && selection) updateSelection()
    true
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(selectionFrame)
  }

  private fun findTarget(): View? = targetTag?.let {
    rootView.findViewById<View>(it) ?: lensAppContext.currentActivity?.findViewById<View>(it)
  }

  @RequiresApi(33)
  private fun updateSelection() {
    val target = findTarget()
    if (target == null || target === this || width == 0 || height == 0 || !isHardwareAccelerated) return
    val density = resources.displayMetrics.density
    if (selectionTarget !== target || configuredWidth != width || configuredHeight != height || configuredRadius != cornerDp) {
      selectionTarget?.setRenderEffect(null)
      selectionTarget = target
      selectionShader = Optics.makeShader(width, height, cornerDp * density, density, context, true)
      configuredWidth = width
      configuredHeight = height
      configuredRadius = cornerDp
      selectionX = Float.NaN
      selectionY = Float.NaN
    }
    val shader = selectionShader ?: return
    // The thumb moves and stretches on the UI thread. Map its actual bounds
    // into the target's coordinates, so the refraction stays attached to the edge.
    lensToGlobal.reset()
    targetToGlobal.reset()
    transformMatrixToGlobal(lensToGlobal)
    target.transformMatrixToGlobal(targetToGlobal)
    if (!targetToGlobal.invert(globalToTarget)) return
    bounds.set(0f, 0f, width.toFloat(), height.toFloat())
    lensToGlobal.mapRect(bounds)
    globalToTarget.mapRect(bounds)
    val w = bounds.width()
    val h = bounds.height()
    if (w <= 0f || h <= 0f) return
    if (selectionX == bounds.left && selectionY == bounds.top && selectionWidth == w && selectionHeight == h) return
    selectionX = bounds.left
    selectionY = bounds.top
    selectionWidth = w
    selectionHeight = h
    // Keep capsule ends through the entire drag. The actual animated bounds
    // converge to a circle, including the shader's refraction and rim lighting.
    Optics.applyShape(shader, w, h, minOf(w, h) / 2f)
    shader.setFloatUniform("origin", selectionX, selectionY)
    shader.setFloatUniform("lightGlass", if (opticsTheme == "light") 1f else 0f)
    target.setRenderEffect(RenderEffect.createRuntimeShaderEffect(shader, "backdrop"))
  }

  init { setWillNotDraw(false) }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (selection || Build.VERSION.SDK_INT < 33 || !canvas.isHardwareAccelerated || width == 0 || height == 0) return
    val reuse = freezeSampling && sourceNode?.hasDisplayList() == true &&
      configuredWidth == width && configuredHeight == height && configuredRadius == cornerDp
    val node = sourceNode ?: RenderNode("MintLensBackdrop").also { sourceNode = it }
    if (!reuse) {
      val target = findTarget() ?: return
      if (target === this) return
      target.getLocationOnScreen(targetLocation)
      getLocationOnScreen(ownLocation)
      // Keep pixels beyond the glass silhouette available to the curved rim.
      val padding = (26 * resources.displayMetrics.density).toInt()
      node.setPosition(-padding, -padding, width + padding, height + padding)
      val recording = node.beginRecording(width + padding * 2, height + padding * 2)
      try {
        recording.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
        recording.translate((targetLocation[0] - ownLocation[0] + padding).toFloat(), (targetLocation[1] - ownLocation[1] + padding).toFloat())
        target.draw(recording)
      } finally {
        node.endRecording()
      }
      if (configuredWidth != width || configuredHeight != height || configuredRadius != cornerDp) {
        Optics.applyToNode(node, width, height, cornerDp * resources.displayMetrics.density,
          resources.displayMetrics.density, context, composerOptics, opticsTheme == "light", composerContour)
        configuredWidth = width
        configuredHeight = height
        configuredRadius = cornerDp
      }
    }
    // The enlarged sampling buffer must never paint outside the actual surface.
    canvas.save()
    canvas.clipRect(0, 0, width, height)
    canvas.drawRenderNode(node)
    canvas.restore()
    if (!freezeSampling) postInvalidateDelayed(33)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(selectionFrame)
    if (Build.VERSION.SDK_INT >= 33) selectionTarget?.setRenderEffect(null)
    selectionTarget = null
    selectionShader = null
    sourceNode?.discardDisplayList()
    if (freezeSampling && Build.VERSION.SDK_INT >= 33 && Trace.isEnabled()) {
      Trace.setCounter("EasyMint.settingsBlurFrozen", 0L)
    }
    sourceNode = null
    configuredWidth = 0
    super.onDetachedFromWindow()
  }
  fun setRadiusDp(value: Float) {
    cornerDp = value
    refreshLens()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    refreshLens()
  }

  private fun refreshLens() { invalidate() }

}

// A transparent sibling to the glass clip: the lower shadow is free to
// extend past the edge without affecting layout, blur, or the light rim.
class CastShadeView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val paint = Paint()
  var radiusDp = 0f
    set(value) { if (field != value) { field = value; resetShade() } }
  var topOutsetDp = 0f
    set(value) { if (field != value) { field = value; resetShade() } }
  var bottomOutsetDp = 0f
    set(value) { if (field != value) { field = value; resetShade() } }

  init { setWillNotDraw(false) }

  private fun resetShade() { paint.shader = null; invalidate() }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    resetShade()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (Build.VERSION.SDK_INT < 33 || !canvas.isHardwareAccelerated || width == 0 || radiusDp <= 0f) return
    val dp = resources.displayMetrics.density
    val glass = parent as? View
    // Align to the same measured native pixels the glass uses; the RN
    // overscan can round by a different fraction of a pixel on either edge.
    val glassHeight = glass?.height?.takeIf { it > 0 }?.toFloat()
      ?: (height - (topOutsetDp + bottomOutsetDp) * dp)
    val glassTop = if (glass != null && top <= 0) -top.toFloat() else topOutsetDp * dp
    val glassWidth = glass?.width?.takeIf { it > 0 }?.toFloat() ?: width.toFloat()
    val glassLeft = if (glass != null && left <= 0) -left.toFloat() else 0f
    if (glassHeight <= 0f) return
    if (paint.shader == null) {
      paint.shader = Optics.makeCastShade(glassWidth, glassHeight, radiusDp * dp, dp, glassLeft, glassTop, context)
    }
    canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
  }
}

@RequiresApi(33)
private object Optics {
  // Only the backdrop layer is sampled. Text and touch targets are siblings above it.
  private var source: String? = null
  private var preset: org.json.JSONObject? = null
  fun makeShader(width: Int, height: Int, radius: Float, dp: Float, context: Context, selection: Boolean, sharedOptics: Boolean = selection): RuntimeShader {
    val materialSource = source ?: context.assets.open("em-liquid-material.agsl")
      .bufferedReader().use { it.readText() }.also { source = it }
    val parameters = preset ?: org.json.JSONObject(context.assets.open("em-liquid-app.json")
      .bufferedReader().use { it.readText() }).getJSONObject("parameters").also { preset = it }
    val shader = RuntimeShader(materialSource)
    shader.setFloatUniform("pixelScale", dp)
    shader.setFloatUniform("selection", if (selection) 1f else 0f)
    shader.setFloatUniform("lightGlass", 0f)
    shader.setFloatUniform("castShadeOverlay", 0f)
    shader.setFloatUniform("composerContour", 0f)
    shader.setFloatUniform("sharedOptics", if (sharedOptics) 1f else 0f)
    shader.setFloatUniform("origin", 0f, 0f)
    shader.setFloatUniform("padding", (26 * dp).toInt().toFloat())
    applyShape(shader, width.toFloat(), height.toFloat(), radius)
    val uniformNames = listOf(
      "heightRatio",
      "normalStep",
      "sideWidth",
      "sideRim",
      "sideTravel",
      "travel",
      "rimStrength",
      "rimRange",
      "faceScale",
      "dispersion",
      "rimDispersion",
      "darkEdge",
      "brightEdge",
      "edgeCenter",
      "edgeWidth",
      "ior",
      "adaptation",
      "environmentMix",
    )
    for (name in uniformNames) {
      val base = parameters.getDouble(name).toFloat()
      val value = if (!sharedOptics) base else when (name) {
        "travel" -> base * 2.5f
        "rimStrength" -> base * 2.5f
        "dispersion" -> base * 5f
        "rimDispersion" -> base * 8f
        "darkEdge" -> maxOf(base, 0.72f)
        "brightEdge" -> maxOf(base, 0.82f)
        else -> base
      }
      shader.setFloatUniform("u_" + name, value)
    }
    return shader
  }

  fun makeCastShade(width: Float, height: Float, radius: Float, dp: Float, left: Float, top: Float, context: Context): RuntimeShader {
    val shader = makeShader(width.toInt().coerceAtLeast(1), height.toInt().coerceAtLeast(1), radius, dp, context, false, sharedOptics = true)
    applyShape(shader, width, height, radius)
    shader.setFloatUniform("castShadeOverlay", 1f)
    shader.setFloatUniform("origin", left, top)
    // Satisfy the shared material's child shader without capturing a backdrop.
    shader.setInputShader("backdrop", LinearGradient(0f, 0f, 1f, 0f, Color.TRANSPARENT, Color.TRANSPARENT, Shader.TileMode.CLAMP))
    return shader
  }

  fun applyShape(shader: RuntimeShader, width: Float, height: Float, radius: Float) {
    val parameters = requireNotNull(preset)
    shader.setFloatUniform("size", width, height)
    shader.setFloatUniform("radius", radius.coerceAtMost(minOf(width, height) / 2f))
    val bevelWidth = height * parameters.getDouble("bevelRatio").toFloat()
    shader.setFloatUniform("bevel", bevelWidth)
    shader.setFloatUniform("refractionWidth", bevelWidth * parameters.getDouble("width").toFloat())
  }

  fun applyToNode(node: RenderNode, width: Int, height: Int, radius: Float, dp: Float,
    context: Context, sharedOptics: Boolean, lightTheme: Boolean, composerContour: Boolean) {
    val shader = makeShader(width, height, radius, dp, context, false, sharedOptics)
    shader.setFloatUniform("lightGlass", if (sharedOptics && lightTheme) 1f else 0f)
    shader.setFloatUniform("composerContour", if (sharedOptics && composerContour) 1f else 0f)
    val lens = RenderEffect.createRuntimeShaderEffect(shader, "backdrop")
    val blurRadius = if (radius < 1f) 8 * dp else requireNotNull(preset).getDouble("blur").toFloat() * dp
    val blur = RenderEffect.createBlurEffect(blurRadius, blurRadius, Shader.TileMode.CLAMP)
    node.setRenderEffect(RenderEffect.createChainEffect(lens, blur))
  }
}
