# Tasks

The task system distributes tasks automatically to a (large) group of annotators based on several criteria, e.g., experience and access rights. For fine-grained control, you can also assign tasks manually.

To set up tasks, you create a task type, a project, and then the tasks themselves.

## Creating a Task Type

First, a _Task Type_ needs to be created:

1. Open `Task Management > Task Types` and click `Add Task Type`.
2. Fill out the form to create the task type:
    - The `Description` field supports Markdown formatting.
    - If you don't have a sophisticated team structure, select the [default team](../users/teams.md).
    - Configure the additional options of the task type (see below).

### Task Type Options

| Option | Description |
|--------|-------------|
| `Annotation Type` | `Skeleton`, `Volume`, or `Skeleton and Volume`. Determines which annotation layers the tasks' annotations have. Can't be changed after the task type was created. |
| `Allowed Modes` | The view modes annotators may use: `Orthogonal` and/or `Flight`. |
| `Preferred Mode` | The view mode tasks open in. Must be one of the allowed modes. If empty, tasks open in the first allowed mode. |
| `Allow Single-node-tree mode ("Soma clicking")` | Lets annotators use the single-node-tree mode, where each new node creates a new tree. Not available for volume-only task types. |
| `Allow Branchpoints` | Lets annotators mark branchpoints. Not available for volume-only task types. |
| `Merger Mode` | Activates the [merger mode](../proofreading/merger_mode.md) automatically when annotators open a task. Not available for volume-only task types. |
| `Allow Volume Interpolation` | Lets annotators label only every second slice and fill the slices in between by [interpolation](../volume_annotation/tools.md#volume-interpolation). Not available for skeleton-only task types. |
| `Restrict Magnifications` | Limits annotating to a range of magnifications, given as power-of-two numbers in `Minimum` and `Maximum` (e.g., `1` and `2` for the finest and second finest magnification). Annotators are warned and can't annotate when zoomed outside the allowed range. For task types with volume annotations, the volume layer only stores data in the allowed magnifications. Can't be changed after the task type was created. |
| `Add Recommended User Settings` | Suggests viewer settings to annotators (see below). |

### Recommended Configuration

With `Add Recommended User Settings`, you can define viewer settings as JSON that annotators should use for the tasks, e.g., a specific zoom or brush size. Use the buttons below the editor to remove orthogonal-only, flight, or volume-only settings that are irrelevant for your task type.

When annotators open a task with a different task type than their previous one and their current settings differ from the recommended ones, WEBKNOSSOS shows the recommended settings in a dialog. Annotators can `Accept` to apply them or `Decline` to keep their own settings.

The following settings are supported:

??? settings
      | Display Name                              | Key                        | Default Value           | Comment                                 |
      |--------------------------------------------|----------------------------|------------------------|-----------------------------------------|
      | Clipping Distance                         | `clippingDistance`           | 80                     | orthogonal mode                         |
      | Only Show Nodes of Current Section        | `clipSkeletonToCurrentSection` | false                | orthogonal mode; always false when camera or dataset is rotated/transformed |
      | Move Value (nm/s)                         | `moveValue`                  | 500                    | orthogonal mode                         |
      | Show Scalebars                            | `displayScalebars`           | false                  |                                         |
      | Single-node-tree mode (Soma clicking)      | `newNodeNewTree`             | false                  |                                         |
      | Auto-center Nodes                         | `centerNewNode`              | true                   |                                         |
      | Plane Display Mode in 3D View              | `tdViewDisplayPlanes`        | WIREFRAME              | NONE or WIREFRAME or DATA               |
      | Display Dataset Borders in 3D View         | `tdViewDisplayDatasetBorders`| true                   |                                         |
      | d/f-Switching                             | `dynamicSpaceDirection`      | true                   |                                         |
      | Highlight Commented Nodes                  | `highlightCommentedNodes`    | false                  |                                         |
      | Override Node Radius                       | `overrideNodeRadius`         | true                   |                                         |
      | Particle Size                              | `particleSize`               | 5                      |                                         |
      | Keyboard delay (ms)                        | `keyboardDelay`              | 0                      |                                         |
      | Show Crosshairs                            | `displayCrosshair`           | true                   |                                         |
      | Classic Controls                           | `useLegacyBindings`          | false                  |                                         |
      | 4 Bit                                      | `fourBit`                    | false                  |                                         |
      | Interpolation                              | `interpolation`              | true                   |                                         |
      | Segmentation Opacity                       | `segmentationOpacity`        | 0                      |                                         |
      | Pattern Opacity                            | `segmentationPatternOpacity` | 40                     |                                         |
      | Zoom                                       | `zoom`                       | 0.8                    |                                         |
      | Render Missing Data Black                  | `renderMissingDataBlack`     | false                  |                                         |
      | Loading Strategy                           | `loadingStrategy`            | BEST_QUALITY_FIRST     | BEST_QUALITY_FIRST or PROGRESSIVE_QUALITY|
      | Clipping Distance                          | `clippingDistanceFlight`     | 60                     | flight mode                             |
      | Move Value (nm/s)                          | `moveValue3d`                | 600                    | flight mode                             |
      | Mouse Rotation                             | `mouseRotateValue`           | 0.001                  |                                         |
      | Keyboard Rotation                          | `rotateValue`                | 0.01                   |                                         |
      | Sphere Radius                              | `sphericalCapRadius`         | 500                    |                                         |
      | Brush Size                                 | `brushSize`                  | 50                     |                                         |

![Create a Task Type](../images/tasks_tasktype.jpeg)
/// caption
Create a Task Type
///

## Creating a Task

Before creating tasks, [set up a project](./projects.md). Then:

1. Open `Task Management > Tasks` and click `Add Task`.
2. Fill out the form to create the task:
    - Enter the starting positions in the lower part of the form.
    - Alternatively, upload an NML file whose nodes are used as starting positions.

Advanced users can also create tasks in bulk with the CSV text input.

![Create a Task](../images/tasks_task.jpeg)
/// caption
Create a Task
///

Optionally, you can specify a required experience for a task. In that case, the task is only assigned to users who have at least the required experience value in that domain. Without a required experience, any member of the project's team can get the task. You can assign [experience levels](../users/new_users.md#experience-levels) to users on the `Users` page.

![Assigning Experiences to users](../images/users_experience.jpeg)
/// caption
Assigning Experiences to users
///

After you created the task, other users in your organization can request tasks from their dashboard (`Tasks` tab).
Unless other projects have a higher priority, they get your task assigned.
Alternatively, you can [assign a task to individual users manually](#manual-task-assignment).
Once users are done working on a task, they mark it as `Finished`.

![Requesting Tasks in the Dashboard](../images/dashboard_tasks.jpeg)
/// caption
Requesting Tasks in the Dashboard
///

Finally, collect and review the completed annotations of a project:

1. Navigate to the `Project` page.
2. Select `View` or `Download` to see all annotations combined.

![Download all Tasks of a Project](../images/tasks_download.jpeg)
/// caption
Download all Tasks of a Project
///

![youtube-video](https://www.youtube.com/embed/2A3en7Kxl3M)

## Automatic Task Assignment

When users request a new task from their dashboard (`Tasks` tab), WEBKNOSSOS picks a fitting task based on these criteria:

- Tasks are only assigned to members of the project's team and, if the task requires an experience, to users with at least the required experience value.
- The instances of a task are assigned to different users.
- Tasks of projects with a higher priority are assigned first.
- Tasks of paused projects are not assigned at all.
- Among tasks with the same priority, WEBKNOSSOS picks one at random.

See [Experience Levels](../users/new_users.md#experience-levels) for how to assign experiences to users.

## Manual Task Assignment

Instead of relying on the automatic distribution, admins can also assign a task instance to a user manually.
Manual assignments bypass the criteria of the automatic distribution.

To assign a task manually:

1. Navigate to the task list.
2. Search for your task by setting the appropriate filters.
3. Click `Manually Assign to User`.
4. Select a user from the dropdown.
5. Confirm the assignment with `OK`.

The user is notified about the manual assignment by email, including a link to start the task.

You can also transfer active and finished task instances to other users, e.g., for proofreading, to continue the annotation, or to change ownership:

1. Navigate to the task list.
2. Search for your task by setting the appropriate filters.
3. Expand the task with the plus icon and locate the task instance.
4. From the `Actions` menu on the right-hand side, select `Transfer`.
5. Select the new user from the dropdown.
6. Confirm the transfer with `OK`.

The new owner of a transferred annotation is notified by email.

![Transfer a task instance to a new user and additional task administration actions.](../images/task_instance_actions.jpg)
/// caption
Transfer a task instance to a new user and additional task administration actions.
///

## Reopening a Finished Task

A finished task instance can be reopened so that its annotator can continue working on it.

Right after finishing a task, annotators can undo this themselves: the viewer shows an `Undo Finish` button next to `Finish and Get Next Task` for a short time (30 seconds by default). Clicking it reopens the previous task. The newly assigned task is not finished or cancelled; it stays open in the dashboard.

After that, an admin or team manager has to reopen the task instance:

1. Navigate to the task list.
2. Search for your task by setting the appropriate filters.
3. Expand the task with the plus icon and locate the finished task instance.
4. From the `Actions` menu on the right-hand side, select `Reopen`.

The task instance becomes active again and reappears in the annotator's task dashboard.
