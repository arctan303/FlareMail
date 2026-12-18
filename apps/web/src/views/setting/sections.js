// 个人设置的分区定义：二级侧边栏与个人设置页共用
// label 存的是 i18n 键，消费方用 $t() 取值。
export const USER_SETTING_SECTIONS = [
  {
    id: 'profile',
    label: 'userSectionProfile',
    icon: 'solar:user-id-linear',
  },
  {
    id: 'appearance',
    label: 'userSectionAppearance',
    icon: 'solar:pallete-2-linear',
  },
  {
    id: 'mailboxes',
    label: 'userSectionMailboxes',
    icon: 'solar:mailbox-linear',
  },
  {
    id: 'security',
    label: 'userSectionSecurity',
    icon: 'solar:shield-check-linear',
  },
]

export const USER_SETTING_DEFAULT_SECTION = 'profile'

export function resolveUserSettingSection(id) {
  return USER_SETTING_SECTIONS.some(section => section.id === id) ? id : USER_SETTING_DEFAULT_SECTION
}

export function getUserSettingSection(id) {
  const resolved = resolveUserSettingSection(id)
  return USER_SETTING_SECTIONS.find(section => section.id === resolved) || USER_SETTING_SECTIONS[0]
}
