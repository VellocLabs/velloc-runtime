/**
 * The Background tasks pane's view part (F-2, F-43): the task whose detail is open, and the
 * sections the person opened or closed, kept in the session's view.
 */
import {
  SUB_AGENT_CATEGORY_DEFAULT_EXPANDED,
  SUB_AGENT_CATEGORY_ORDER,
  type SubAgentCategory,
} from './backgroundSubAgents'
import { defineViewPart } from './sessionView/viewPart'

export type BackgroundTasksView = {
  /** The task (sub-agent session id) whose detail is open; the list when absent. */
  detail?: string
  /** Sections toggled away from their default. */
  sections: Partial<Record<SubAgentCategory, boolean>>
}

const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/

/** Security: a stored value is untrusted; only a well-formed task id and known sections are kept. */
export function loadBackgroundTasksView(raw: unknown): BackgroundTasksView | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entry = raw as Record<string, unknown>
  const view: BackgroundTasksView = { sections: {} }
  if (typeof entry.detail === 'string' && TASK_ID.test(entry.detail)) view.detail = entry.detail
  const sections = entry.sections
  if (sections && typeof sections === 'object' && !Array.isArray(sections)) {
    for (const category of SUB_AGENT_CATEGORY_ORDER) {
      const value = (sections as Record<string, unknown>)[category]
      if (typeof value === 'boolean' && value !== SUB_AGENT_CATEGORY_DEFAULT_EXPANDED[category]) {
        view.sections[category] = value
      }
    }
  }
  return view
}

export const BACKGROUND_TASKS_VIEW = defineViewPart<BackgroundTasksView>({
  name: 'tasks',
  defaultValue: { sections: {} },
  load: loadBackgroundTasksView,
})
