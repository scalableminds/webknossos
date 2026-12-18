# Dashboard

The dashboard is your starting point in WEBKNOSSOS. Its tabs let you:

- [manage your datasets](#datasets) and start new annotations,
- [continue working on your annotations](#annotations),
- [request and work on tasks](#tasks),
- [explore featured community datasets](#featured-publications).

## Datasets

The `Datasets` tab lists all datasets that you can access.
You can either _view_ a dataset without making any changes, or start a new annotation on it.
Search for a dataset with the search bar or sort the table by any of its columns.

What you can do on this tab depends on your user role:

- **Regular users** can create or resume annotations and work on tasks.
- **[Admins, Dataset Managers, and Team Managers](../users/access_rights.md)** can also perform administrative actions, manage access rights, and change dataset settings.

Learn more about managing datasets in the [Datasets guide](../datasets/index.md) and about [organizing datasets in folders](../datasets/organization.md).

![Dashboard for Team Managers or Admins with access to dataset settings and additional administration actions.](../images/screenshot_DS_management.png)
/// caption
Dashboard for Team Managers or Admins with access to dataset settings and additional administration actions.
///

## Annotations

The `Annotations` tab lists all annotations (skeleton, volume, or both) that you started on a dataset outside of tasks, as well as annotations that others shared with you.
You create annotations by starting a new annotation from the `Datasets` tab or from the data viewer, or by uploading an existing annotation from your computer (e.g., an [NML file](../data/nml.md) for skeleton annotations).

- `Open` and `Download` an annotation with the actions in its row.
- Rename, edit tags, `Archive`, and `Lock`/`Unlock` an annotation in its `Details` sidebar, which opens when you click its row.
- **Filter by tags**: Add custom tags to annotations to organize and group them. Click one or several tags to show only the annotations that carry them.

![Manage and resume your skeleton and volume annotations.](../images/dashboard_annotations.png)
/// caption
Manage and resume your skeleton and volume annotations.
///

### Archived Annotations

Archiving hides an annotation from the list without deleting it. To archive an annotation, click `Archive` in its `Details` sidebar. This is only possible for annotations you can edit. Locked annotations need to be unlocked first.

Archived annotations are hidden from the annotation list by default. To find them, open the `Status` filter above the annotation list and select `Archived` (instead of the default `Open`). Archived annotations cannot be edited. Click `Reopen` next to an archived annotation to move it back to your open annotations.

![Annotations can be archived to declutter your dashboard.](../images/dashboard_archive.png)
/// caption
Annotations can be archived to declutter your dashboard.
///

### Shared Annotations

The `Annotations` tab also lists annotations that other members of your organization shared with your teams via [Team Sharing](../sharing/annotation_sharing.md#team-sharing-collaboration). An annotation only shows up if your account is a member of one of these teams.

You can view these annotations (read-only) or copy them to your account to modify them. Read more about sharing your own annotations in the [Sharing guide](../sharing/annotation_sharing.md).

## Tasks

With tasks, you can coordinate large annotation projects with the users of your organization.
Tasks are small annotation assignments that WEBKNOSSOS distributes to users automatically, e.g., to student assistants, scientific staff, or external collaborators.

On the `Tasks` tab, users can request new tasks, continue working on their current tasks, and finish them.
WEBKNOSSOS assigns tasks based on the user's experience, the project priority, and task availability.
Read more in the [Tasks and Projects guide](../tasks_projects/index.md).
If you finished a task by mistake, see [Reopening a Finished Task](../tasks_projects/tasks.md#reopening-a-finished-task).

![Tasks can be distributed to users. Tasks can include rich instructions.](../images/dashboard_tasks.jpeg)
/// caption
Tasks can be distributed to users. Tasks can include rich instructions.
///

## Featured Publications

The `Featured Publications` tab lists public community datasets and their publications hosted by the WEBKNOSSOS team. Feel free to explore these datasets or to build upon them.

[Contact us](mailto:support@webknossos.org) if you would like your data and publication to be featured here as well.

![The list of featured community datasets.](../images/dashboard_featured_publications.png)
/// caption
The list of featured community datasets.
///
