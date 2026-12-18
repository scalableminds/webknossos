# Dataset Organization and Folders

In the dashboard, you can see all datasets of your organization (if you have the necessary permissions).

## Folders

Organize datasets in folders by dragging a dataset from the table to a folder in the left sidebar.

- **Create a folder**: Click the `Add Folder` button above the dataset table, or right-click a folder in the sidebar and select `New Folder` (for the root folder) or `New Subfolder` (for any other folder). In the dialog, enter the folder's name and, optionally, set its access permissions right away.
- **Edit a folder**: Right-click it to change its name or its access permissions.
- **Move several datasets at once**: As in typical file explorers, ++ctrl++ + left click adds individual datasets to the selection, and ++shift++ + left click selects a range of datasets. Then drag the selection to a folder.

The access permissions of a folder are a list of teams that have access to it.
Permissions are cumulative: users who have access to a parent folder can also access all of its subfolders, even if the access permissions of a subfolder are empty.

Admins, dataset managers, and team managers can create a new [team](../users/teams.md) directly from the access permissions dropdown (via `Create new team`) without leaving the dialog. The `Add users to teams …` link in the same dropdown opens the [user administration](../users/new_users.md#adding-users-to-teams), where users can be assigned to teams.

## Tags and Metadata

In addition to folders, you can tag datasets:
To add a tag, click into the `Tags` cell of the dataset's row and type the new tag. To remove one, click the × on the tag. You can also edit tags in the right sidebar after selecting a dataset.

In the right sidebar, you can also add metadata to a dataset: text, numbers, or multi-item text as key-value pairs.

![Adding metadata](../images/metadata_dataset.gif)
/// caption
Adding metadata to a dataset as key-value pairs to keep it organized and manageable.
///

## Shared View Configuration

Datasets in the same folder often should look the same when they are opened. Instead of configuring each of them by hand, you can set up one dataset and then copy its settings to the rest of the folder. See [Applying a View Configuration to a Whole Folder](./settings.md#applying-a-view-configuration-to-a-whole-folder).
