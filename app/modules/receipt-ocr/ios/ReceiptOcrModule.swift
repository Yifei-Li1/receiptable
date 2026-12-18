import ExpoModulesCore
import ImageIO
import UIKit
import Vision

/// On-device OCR with Apple Vision. Each Vision observation is one printed line, so every block
/// returned here holds exactly one line.
///
/// Image loading, orientation and downsampling adapted from expo-ocr-kit (MIT).
public class ReceiptOcrModule: Module {
  private let maxImageDimension = 2000

  public func definition() -> ModuleDefinition {
    Name("ReceiptOcr")

    AsyncFunction("recognizeText") { (uri: String, script: String) throws -> [String: Any] in
      try self.recognizeText(uri: uri, script: script)
    }
  }

  private func languages(for script: String) -> [String] {
    switch script {
    case "japanese": return ["ja-JP", "en-US"]
    case "chinese": return ["zh-Hans", "zh-Hant", "en-US"]
    case "korean": return ["ko-KR", "en-US"]
    default: return ["en-US", "fr-FR", "de-DE", "es-ES", "it-IT", "pt-BR"]
    }
  }

  private func recognizeText(uri: String, script: String) throws -> [String: Any] {
    let trimmedUri = uri.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedUri.isEmpty else {
      throw OcrError.invalidUri("Image URI must not be empty.")
    }

    let imageURL = try resolveImageURL(from: trimmedUri)
    let imageSource = try loadImageSource(from: imageURL)
    let cgImage = try loadDownsampledCGImage(from: imageSource, url: imageURL)
    let imageSize = resolvedImageSize(from: imageSource, fallbackImage: cgImage)

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    // Keep only languages this iOS version actually supports, in our preferred order.
    let supported = (try? request.supportedRecognitionLanguages()) ?? []
    let wanted = languages(for: script).filter { supported.contains($0) }
    if !wanted.isEmpty {
      request.recognitionLanguages = wanted
    }

    // The thumbnail is created with the EXIF transform applied, so it is already upright.
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
    try handler.perform([request])

    let observations = request.results ?? []
    let blocks: [[String: Any]] = observations.compactMap { observation in
      guard let candidate = observation.topCandidates(1).first else { return nil }
      let box = boundingBoxMap(for: observation.boundingBox, imageSize: imageSize)
      return [
        "text": candidate.string,
        "boundingBox": box,
        "lines": [["text": candidate.string, "boundingBox": box]]
      ]
    }

    let fullText = blocks.compactMap { $0["text"] as? String }.joined(separator: "\n")
    return ["text": fullText, "blocks": blocks, "script": script, "languages": request.recognitionLanguages]
  }

  private func resolveImageURL(from uri: String) throws -> URL {
    if let url = URL(string: uri), url.scheme != nil {
      return url
    }
    let fileURL = URL(fileURLWithPath: uri)
    guard FileManager.default.fileExists(atPath: fileURL.path) else {
      throw OcrError.invalidUri("Unable to resolve image URL from URI: \(uri)")
    }
    return fileURL
  }

  private func loadImageSource(from url: URL) throws -> CGImageSource {
    guard let imageSource = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw OcrError.unreadableImage("Failed to create an image source for URL: \(url.absoluteString)")
    }
    return imageSource
  }

  private func loadDownsampledCGImage(from imageSource: CGImageSource, url: URL) throws -> CGImage {
    let options: CFDictionary = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: false,
      kCGImageSourceThumbnailMaxPixelSize: maxImageDimension
    ] as CFDictionary

    if let thumbnail = CGImageSourceCreateThumbnailAtIndex(imageSource, 0, options) {
      return thumbnail
    }
    guard let cgImage = CGImageSourceCreateImageAtIndex(imageSource, 0, nil) else {
      throw OcrError.unreadableImage("Failed to decode image data at URL: \(url.absoluteString)")
    }
    return cgImage
  }

  /// Size of the upright original image, so boxes match the photo's pixel coordinates.
  private func resolvedImageSize(from imageSource: CGImageSource, fallbackImage: CGImage) -> CGSize {
    guard
      let properties = CGImageSourceCopyPropertiesAtIndex(imageSource, 0, nil) as? [CFString: Any],
      let pixelWidth = properties[kCGImagePropertyPixelWidth] as? CGFloat,
      let pixelHeight = properties[kCGImagePropertyPixelHeight] as? CGFloat
    else {
      return CGSize(width: fallbackImage.width, height: fallbackImage.height)
    }

    let orientation = (properties[kCGImagePropertyOrientation] as? UInt32)
      .flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up
    switch orientation {
    case .left, .leftMirrored, .right, .rightMirrored:
      return CGSize(width: pixelHeight, height: pixelWidth)
    default:
      return CGSize(width: pixelWidth, height: pixelHeight)
    }
  }

  private func boundingBoxMap(for boundingBox: CGRect, imageSize: CGSize) -> [String: Double] {
    // Vision uses normalized coordinates with a bottom-left origin.
    return [
      "x": boundingBox.origin.x * imageSize.width,
      "y": (1 - boundingBox.origin.y - boundingBox.height) * imageSize.height,
      "width": boundingBox.width * imageSize.width,
      "height": boundingBox.height * imageSize.height
    ]
  }
}

private enum OcrError: LocalizedError {
  case invalidUri(String)
  case unreadableImage(String)

  var errorDescription: String? {
    switch self {
    case .invalidUri(let message), .unreadableImage(let message):
      return message
    }
  }
}
