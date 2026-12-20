export interface TapToPayEducationPlugin {
  /** Present Apple's How to Tap overlay. Resolves presented=false when the OS cannot show it. */
  showHowToTap(): Promise<{ presented: boolean }>;
  /** True when this Android phone reports NFC hardware. iOS Tap to Pay phones have NFC. */
  hasNfc(): Promise<{ hasNfc: boolean }>;
}
