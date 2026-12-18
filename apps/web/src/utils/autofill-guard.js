// 设置页不是登录表单：阻止浏览器把已保存的账号密码自动填进普通输入框。
// 不依赖组件内部实现，页面里所有输入框（包括子组件）都会被标记。
export function hardenAutofill(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return
  root.querySelectorAll('input, textarea').forEach(input => {
    if (input.dataset.autofillGuard) return
    input.dataset.autofillGuard = '1'
    const type = (input.getAttribute('type') || 'text').toLowerCase()
    if (type === 'password') {
      input.setAttribute('autocomplete', 'new-password')
    } else if (!input.hasAttribute('autocomplete')) {
      input.setAttribute('autocomplete', 'off')
    }
  })
}
