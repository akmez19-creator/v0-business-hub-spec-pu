// Logical portrait size shared by iPhone 16 Pro Max and 17 Pro Max.
export const PHONE_WIDTH = 440
export const PHONE_HEIGHT = 956

export function phoneScale(width: number, height: number, fullWidth: boolean) {
  const scale = Math.min(1, width / PHONE_WIDTH)
  return fullWidth ? scale : Math.min(scale, height / PHONE_HEIGHT)
}
