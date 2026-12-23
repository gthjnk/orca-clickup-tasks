// The port between the worker's services and a task tracker. ClickUp is the only adapter
// (src/clickup/); services depend on this interface, never on ClickUp DTOs or fetch.
// Worker-only. Every method throws PluginError (src/shared/errors.ts) on failure.
import type {
  ChecklistAction,
  ClickUpUser,
  CommentCursor,
  CommentInput,
  CommentPage,
  Person,
  SpaceChildren,
  SpaceRef,
  StatusOption,
  TaskComment,
  TaskCreateInput,
  TimeEntryRef,
  TimeEntriesPage,
  TimeEntryHistory,
  TaskDetail,
  TaskPatch,
  CustomField,
  TaskSummary,
  Team,
  TaskSearchResult
} from '../shared/model'

export interface TaskTracker {
  /** Checks the token and returns its user. Throws 'auth_invalid' when refused. */
  verify(): Promise<ClickUpUser>
  /** Workspaces (ClickUp "teams") the token can see. */
  listTeams(): Promise<Team[]>
  /**
   * Open tasks assigned to `userId` in `teamId`, subtasks included, every page up to `maxPages`
   * (100 tasks a page). Sorted by ClickUp's default order.
   */
  listMyTasks(teamId: string, userId: string, options?: { maxPages?: number }): Promise<TaskSummary[]>
  /** A single My Tasks page with continuation metadata. */
  listMyTasksPage?(teamId: string, userId: string, page: number): Promise<{ tasks: TaskSummary[]; lastPage: boolean; rawCount?: number }>
  /** One task with its markdown description, checklists, subtasks, assignees and attachments. */
  getTask(taskId: string): Promise<TaskDetail>
  /** Spaces of a Workspace the token can see (archived ones excluded). */
  listSpaces(teamId: string): Promise<SpaceRef[]>
  /** A Space's Folders (each with its Lists) and folderless Lists. Hidden/archived ones excluded. */
  listSpaceChildren(spaceId: string): Promise<SpaceChildren>
  /** One page (100 tasks) of a List, subtasks included; open tasks only unless `includeClosed`. */
  searchTasks?(teamId: string, query: string, page: number): Promise<{ tasks: TaskSummary[]; lastPage: boolean }>
  listTasksInList(listId: string, options: { page: number; includeClosed: boolean }): Promise<{ tasks: TaskSummary[]; lastPage: boolean }>
  /** Newest 25 comments, or the 25 older than `before`. */
  listComments(taskId: string, before?: CommentCursor): Promise<CommentPage>
  /** Threaded replies of one comment, oldest first (the parent is not included). */
  listReplies(commentId: string): Promise<TaskComment[]>
  /** The statuses of a List, ordered by `order`. */
  listStatuses(listId: string): Promise<StatusOption[]>
  listCustomFields(listId: string): Promise<CustomField[]>
  setStatus(taskId: string, status: string): Promise<void>

  /** Writes the given fields of a task (PUT /task/{id}); only the patch's keys are sent. */
  updateTask(taskId: string, patch: TaskPatch): Promise<void>
  /** Adds a tag to the task, creating the Space tag when it does not exist. */
  addTag(taskId: string, name: string): Promise<void>
  removeTag(taskId: string, name: string): Promise<void>
  /** Tag names of a Space, sorted. */
  listSpaceTags(spaceId: string): Promise<string[]>
  /** Members of a Workspace (team). */
  listMembers(teamId: string): Promise<Person[]>
  /** One checklist write on the task. */
  checklist(taskId: string, action: ChecklistAction): Promise<void>
  /** Creates a subtask of `parentId` in `listId`; answers the new task's id. */
  createSubtask(listId: string, parentId: string, name: string): Promise<string>

  /** Creates a top-level task in `listId`; answers the created task in detail shape. */
  createTask(listId: string, input: TaskCreateInput): Promise<TaskDetail>

  /** The authenticated user's running time entry, or null. Negative duration means running. */
  getRunningTimeEntry(teamId: string): Promise<TimeEntryRef | null>
  /** Starts the authenticated user's timer on a task. */
  startTimeEntry(teamId: string, taskId: string): Promise<TimeEntryRef>
  /** Stops the authenticated user's running timer; answers the completed entry. */
  stopTimeEntry(teamId: string): Promise<TimeEntryRef>
  listTimeEntries(teamId: string, taskId: string, options: { from?: number; to?: number; page: number; userId?: string }): Promise<TimeEntriesPage>
  createTimeEntry(teamId: string, input: { taskId: string; start: number; durationMs: number; description: string }): Promise<TimeEntryHistory>
  updateTimeEntry(teamId: string, entryId: string, input: { taskId: string; start?: number; durationMs?: number; description?: string }): Promise<TimeEntryHistory>
  deleteTimeEntry(teamId: string, entryId: string): Promise<void>

  addComment(taskId: string, comment: CommentInput): Promise<void>
  replyComment(commentId: string, comment: CommentInput): Promise<void>
  editComment(
    commentId: string,
    edit: { text?: string; assigneeId?: string | null; resolved?: boolean }
  ): Promise<void>
  deleteComment(commentId: string): Promise<void>
}

/** Builds a tracker for one token. The worker creates a new one when the token changes. */
export type TaskTrackerFactory = (token: string) => TaskTracker
