# Access Rights and Roles

The WEBKNOSSOS permission system controls:

- read and write access to datasets,
- access to administration features.

There are four roles, divided into team-based and organization-wide roles:

*On a per team basis:*

  - __Member:__ A regular user account. Members can only access the datasets of their teams and create annotations for them. They can work on tasks created by their `Team Manager` or an `Admin`. They can only access their own annotations and [annotations shared with them](../sharing/annotation_sharing.md).

  - __Team Manager:__ Manages a specific team. Team Managers can create and administer [tasks, task types, and projects](../tasks_projects/tasks.md) of their teams. They can also activate newly registered users and add users to or remove them from their teams. Team Managers can access all annotations of the users of their teams. Like regular `Members`, they can only access the datasets of their teams and create annotations for them.

*On an organizational level:*

  - __Admin:__ Manages the whole organization. Admins can access all administrative settings (like `Team Managers`, but for all teams) and have full control over all datasets (like `Dataset Managers`). They can promote other users to `Admin` or `Dataset Manager` with the `Edit Teams and Permissions` dialog at the top of the user list. Admins can access all annotations, datasets, projects, tasks, etc. of their organization and can modify any setting of the organization. Admins have the most permissions in your organization, so assign this role with care.

  - __Dataset Manager:__ Manages all datasets of the organization. Dataset Managers have full read and write access to all datasets of their organization, even if a dataset is only available to a specific team. They can also set the team permissions of datasets. Use this role for power users who regularly upload datasets or who need access to all datasets.
  Unlike `Admins`, Dataset Managers do **not** have access to the administration pages for users, tasks, and projects.


Only *Admins* and *Team Managers* can see the `Admin` menu in the navigation bar.

By default, a newly uploaded dataset can only be accessed by `Admins` and `Dataset Managers`. Assign one or more teams to the dataset during or after the upload. Otherwise, regular `Members` and `Team Managers` can't see the dataset in their dashboard, let alone annotate it. `Team Managers` can also upload datasets via the UI and assign teams during the upload. Members of newly added teams who could not see the dataset before are notified by email.

Users are also notified by email when someone else changes their team memberships or their role (`Admin`, `Dataset Manager`, `Team Manager`).

For sharing datasets publicly or with outside collaborators, see the [guide on sharing datasets](../sharing/dataset_sharing.md).


| Action                                           	| Admin 	| Dataset Manager 	| Team Manager 	| Team Member 	|
|--------------------------------------------------	|-------	|-----------------	|--------------	|-------------	|
| Access datasets of own teams                        	| Yes   	| Yes             	| Yes          	| Yes         	|
| Access datasets of other teams                      	| Yes   	| Yes             	| No           	| No          	|
| Edit datasets of own teams                       	| Yes   	| Yes             	| Yes          	| No          	|
| Edit datasets of other teams                     	| Yes   	| Yes             	| No           	| No          	|
| Delete datasets of own teams                       	| Yes   	| Yes             	| Yes          	| No          	|
| Delete datasets of other teams                     	| Yes   	| Yes             	| No           	| No          	|
| Access all users of own teams                       	| Yes   	| Yes             	| Yes          	| Yes         	|
| Access all users of other teams                     	| Yes   	| Yes             	| Yes          	| No          	|
| Change own username                              	| Yes   	| Yes             	| Yes          	| Yes         	|
| Change other users' username¹                    	| Yes   	| No              	| No           	| No          	|
| Assign/remove team membership to own teams       	| Yes   	| No              	| Yes          	| No          	|
| Make other users team manager of own teams   	| Yes   	| No              	| Yes          	| No          	|
| Make other users team manager of other teams   	| Yes   	| No              	| No           	| No          	|
| Grant *Dataset Manager* role to others        	| Yes   	| No              	| No           	| No          	|
| Grant *Admin* role to others                           	| Yes   	| No              	| No           	| No          	|
| Access time tracking for oneself                       	| Yes   	| Yes             	| Yes          	| Yes         	|
| Access time tracking for users of managed teams          	| Yes   	| No              	| Yes          	| No          	|
| Create scripts (visible to everyone)            	| Yes   	| No              	| Yes          	| No          	|
| Upload Datasets via UI                           	| Yes   	| Yes             	| Yes          	| No          	|
| Set team access permissions for datasets    	| Yes   	| Yes              	| Yes          	| No          	|
| Get tasks again after canceling an instance     	| Yes   	| No              	| Yes          	| No          	|
| Access to Statistics Menu  	| Yes   	| No              	| Yes          	| No          	|

¹Not available on webknossos.org.
