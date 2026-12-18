package expo.modules.receiptocr

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizerOptionsInterface
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.max

/**
 * On-device OCR with Google ML Kit. The Japanese / Chinese / Korean recognizers also read Latin
 * letters and digits, so one pass per image is enough for receipts.
 *
 * Image loading, EXIF rotation and downsampling adapted from expo-ocr-kit (MIT).
 */
class ReceiptOcrModule : Module() {
  private data class PreparedImage(val image: InputImage, val scaleFactor: Int)

  private data class DecodedBitmap(val bitmap: Bitmap, val sampleSize: Int)

  companion object {
    private const val MAX_IMAGE_DIMENSION = 2000
  }

  override fun definition() = ModuleDefinition {
    Name("ReceiptOcr")

    AsyncFunction("recognizeText") Coroutine { uri: String, script: String ->
      recognizeText(uri, script)
    }
  }

  private fun optionsFor(script: String): TextRecognizerOptionsInterface =
    when (script) {
      "japanese" -> JapaneseTextRecognizerOptions.Builder().build()
      "chinese" -> ChineseTextRecognizerOptions.Builder().build()
      "korean" -> KoreanTextRecognizerOptions.Builder().build()
      else -> TextRecognizerOptions.DEFAULT_OPTIONS
    }

  private suspend fun recognizeText(uri: String, script: String): Map<String, Any> {
    val normalizedUri = uri.trim()
    require(normalizedUri.isNotEmpty()) { "Image URI must not be empty." }

    val context = requireNotNull(appContext.reactContext) { "React context is unavailable." }
    val imageUri = Uri.parse(normalizedUri)
    val prepared = withContext(Dispatchers.IO) { createInputImage(context.contentResolver, imageUri) }

    val recognizer = TextRecognition.getClient(optionsFor(script))
    return try {
      val result = recognizer.process(prepared.image).await()
      mapResult(result, prepared.scaleFactor)
    } finally {
      recognizer.close()
    }
  }

  private fun mapResult(result: Text, scaleFactor: Int): Map<String, Any> =
    mapOf(
      "text" to result.text,
      "blocks" to result.textBlocks.map { block ->
        mapOf(
          "text" to block.text,
          "boundingBox" to rectToMap(block.boundingBox, scaleFactor),
          "lines" to block.lines.map { line ->
            mapOf(
              "text" to line.text,
              "boundingBox" to rectToMap(line.boundingBox, scaleFactor)
            )
          }
        )
      }
    )

  private fun createInputImage(contentResolver: ContentResolver, imageUri: Uri): PreparedImage {
    val decoded = decodeScaledBitmap(contentResolver, imageUri)
    return if (decoded != null) {
      PreparedImage(
        image = InputImage.fromBitmap(decoded.bitmap, resolveRotationDegrees(contentResolver, imageUri)),
        scaleFactor = decoded.sampleSize
      )
    } else {
      PreparedImage(
        image = InputImage.fromFilePath(requireNotNull(appContext.reactContext), imageUri),
        scaleFactor = 1
      )
    }
  }

  private fun decodeScaledBitmap(contentResolver: ContentResolver, imageUri: Uri): DecodedBitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    contentResolver.openInputStream(imageUri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, bounds)
    } ?: return null
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    val sampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight)
    val decodeOptions = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val bitmap = contentResolver.openInputStream(imageUri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, decodeOptions)
    } ?: return null
    return DecodedBitmap(bitmap, sampleSize)
  }

  private fun calculateInSampleSize(width: Int, height: Int): Int {
    var sampleSize = 1
    var w = width
    var h = height
    while (max(w, h) > MAX_IMAGE_DIMENSION) {
      w /= 2
      h /= 2
      sampleSize *= 2
    }
    return sampleSize
  }

  private fun resolveRotationDegrees(contentResolver: ContentResolver, imageUri: Uri): Int =
    contentResolver.openInputStream(imageUri)?.use { stream ->
      when (ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
        ExifInterface.ORIENTATION_ROTATE_90 -> 90
        ExifInterface.ORIENTATION_ROTATE_180 -> 180
        ExifInterface.ORIENTATION_ROTATE_270 -> 270
        else -> 0
      }
    } ?: 0

  private fun rectToMap(rect: Rect?, scaleFactor: Int): Map<String, Int> {
    if (rect == null) return mapOf("x" to 0, "y" to 0, "width" to 0, "height" to 0)
    return mapOf(
      "x" to rect.left * scaleFactor,
      "y" to rect.top * scaleFactor,
      "width" to rect.width() * scaleFactor,
      "height" to rect.height() * scaleFactor
    )
  }

  private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { continuation ->
    addOnSuccessListener { continuation.resume(it) }
    addOnFailureListener { continuation.resumeWithException(it) }
    addOnCanceledListener { continuation.cancel() }
  }
}
