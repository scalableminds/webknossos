# Projects

A project is a group of related tasks. Each project has a priority that affects the order in which its tasks are assigned to users. You can pause and resume projects to manage workloads and priorities.

## Creating a Project

To create a project:

1. Open `Task Management > Annotation Projects` and click `Add Project`.
2. Fill out the form to create the project:
    - `Priority`: Tasks of projects with a higher priority are assigned to users first.
    - `Time Limit per Task Instance`: The expected completion time of a task instance. The project owner gets an email notification if an annotator exceeds this limit.

![Create a Project](../images/tasks_project.jpeg)
/// caption
Create a Project
///

To pause or resume a project, open `Task Management > Annotation Projects` and click the pause/resume icon in the project's `Actions` column.

The `Progress` column of the project list shows how far along each project is: a bar with the finished, active, and pending task instances and the share of finished instances. Hover over the bar to see the exact numbers. You can sort the list by progress and filter it, e.g., for projects with pending instances or for projects where all instances are finished.


## Project Progress and Statistics

The `Task Management` menu in the navigation bar contains two reports for tracking the progress of your projects.

![youtube-video](https://www.youtube.com/embed/E6BA0GXCtiw)

### Project Progress View

The `Project Progress` report gives a compact overview across all projects of a selected team.

1. Select `Task Management > Project Progress` in the navigation bar.
2. Pick a team in the filter section.
3. Click `Search`.

The table includes:

- `Project`: Project name (paused projects are marked with a pause icon).
- `Tasks`: Number of tasks in the project.
- `Priority`: Current project priority used for task assignment.
- `Time [h]`: Total annotation time.
- `Instances`: A bar graph showing the total number of finished/active/pending task instances.

Notes:

- The view refreshes automatically at regular intervals and can also be refreshed manually.
- You can re-open the team filter panel at any time via the settings button.

### Time Tracking View

The `Annotation Time per User` report helps analyze workload and throughput per user.

1. Open `Task Management > Time Tracking` in the navigation bar.
2. Configure filters to narrow the results:
   - Include only tasks from projects and/or all annotations
   - Teams
   - Date range

The report provides:

- Per-user totals for annotation/task count and tracked time
- Average time per task/annotation
- Expandable rows for detailed per-user time-tracking entries
- CSV export for the current overview
- Per-user CSV export of detailed time spans

Tips:

- Start with a narrow date range and one team for faster analysis.
- Use the detailed per-user export when preparing quality reviews, audits, or billing reports.
