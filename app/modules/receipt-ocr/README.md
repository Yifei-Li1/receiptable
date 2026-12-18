# receipt-ocr (local Expo module)

On-device text recognition used by the scan screen.

- **Android:** Google ML Kit Text Recognition v2, with the Latin, Japanese, Chinese and Korean models
  bundled in the app. The Japanese, Chinese and Korean models also read Latin letters and digits.
- **iOS:** Apple Vision (`VNRecognizeTextRequest`, accurate mode) with the matching recognition languages.

`recognizeText(uri, script)` returns blocks, each with its lines; every block and line has a bounding
box in the original image's pixel coordinates (top-left origin).

Adapted from [expo-ocr-kit](https://github.com/ManojKanth/expo-ocr-kit) (MIT) — image loading,
EXIF rotation and downsampling are kept from it; language selection and per-line output were added.

Native code: after changing anything under `android/` or `ios/`, rebuild the app
(`npx expo run:android` / `npx expo run:ios`); a Metro reload is not enough.
