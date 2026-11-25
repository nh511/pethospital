const allowedElements = new Set(['p', 'br', 'strong', 'em', 'u', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'blockquote', 'code', 'pre', 'a'])

export function guidePreview(source: string) {
  const template = document.createElement('template')
  template.innerHTML = source
  const preview = document.createElement('div')
  const pending: { node: ChildNode; target: HTMLElement }[] =
    Array.from(template.content.childNodes, node => ({ node, target: preview })).reverse()

  while (pending.length) {
    const { node, target } = pending.pop()!
    if (node.nodeType === Node.TEXT_NODE) {
      target.append(document.createTextNode(node.textContent ?? ''))
      continue
    }
    if (!(node instanceof Element) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml'
        || !allowedElements.has(node.localName)) continue
    const element = document.createElement(node.localName)
    if (element instanceof HTMLAnchorElement) {
      try {
        const url = new URL(node.getAttribute('href') ?? '')
        if (url.protocol === 'https:') {
          element.href = url.href
          element.target = '_blank'
          element.rel = 'noopener noreferrer'
        }
      } catch {
        // Invalid links are displayed as text.
      }
    }
    target.append(element)
    for (const child of Array.from(node.childNodes).reverse()) pending.push({ node: child, target: element })
  }
  return preview.innerHTML
}
