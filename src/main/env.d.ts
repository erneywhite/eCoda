declare module '*?asset' {
  const src: string
  export default src
}

// Vite inlines the file's text (used for the OBS widget page).
declare module '*?raw' {
  const text: string
  export default text
}
