# Annotation Sharing

Besides datasets, you can also share complete annotations, e.g., a large-scale skeleton reconstruction.
Sharing works for both skeleton and volume annotations.

## Annotation Permissions

There are three permission levels to control who can see an annotation if they know the annotation URL, plus an additional team sharing option:

- `Private`: Only you and your team manager have access to the annotation.
- `Internal`: All members of your organization have access to the annotation. This is the default.
- `Public`: Everybody can access the annotation, even without logging in.
- In addition, [Team Sharing](#team-sharing-collaboration) lists the annotation in the `Annotations` tab of the dashboard of other organization members.

To change the visibility of an annotation, follow these steps:

1. Open your annotation from the dashboard.
2. Select `Menu > Share` in the [toolbar](../ui/toolbar.md).
3. Select the desired permission level.

![Configure the Annotation Permissions](../images/sharing_modal_visibility.jpeg)

Additionally, you can allow other users who can see your annotation to edit it as well. By default, only one person can edit the annotation at a time (see [Exclusive Editing](#exclusive-editing-default)).

## Link Sharing

Annotations can be shared via a link. To open the link, recipients need access to the annotation according to the permissions above:

- `Public` annotations don't require a login. They are a great option for sharing a link to your annotation on social media or your website.
  The underlying dataset must also be shared, either [publicly](./dataset_sharing.md#public-sharing) or [privately](./dataset_sharing.md#private-sharing) (via a link with a token). Otherwise, WEBKNOSSOS can't load the annotation and shows an error.
- `Internal` annotations require recipients to log in with their WEBKNOSSOS account.
  This is mainly used for sharing annotations with co-workers, e.g., to point out interesting positions. Since the link encodes your position, rotation, zoom, etc., your co-workers jump right into the annotation at your location.
- `Private` annotations can't be shared. However, your team manager and admins can still view them.

Unless you allow others to edit it, a shared annotation is read-only for everyone except you.
To modify it, your co-workers can click the `Copy to my Account` button in the toolbar.
This creates a copy of the annotation in their account that they can edit, similar to a fork on GitHub. Changes to the copy are not synced with the original.

To get the sharing link of an annotation, follow the same steps as for changing the viewing permissions:

1. Open your annotation.
2. Select `Menu > Share` in the [toolbar](../ui/toolbar.md).
3. Copy the sharing link.

![Get the Annotation Sharing Link](../images/sharing_modal_link.jpeg)

### Sharing Link Format

By default, WEBKNOSSOS shortens sharing links for ease of use. Use the `Shorten this link` toggle next to the link field in the Share dialog to switch between shortened and full-length links.

The sharing link encodes properties like the current position, rotation, zoom, active mapping, visible meshes, and the camera of the 3D viewport.
Anyone who opens the link sees the same view that you saw when you copied it.
You can also create links manually or programmatically to direct users to specific locations in a dataset.

The information is JSON-encoded in the URL fragment and has the following format (flow type definition):

<details>
  <summary>URL Fragment Format</summary>
  
  ```javascript
  type MappingType = "JSON" | "AGGLOMERATE";
  type ViewMode = "orthogonal" | "flight";
  type Vector3 = [number, number, number];
  // For datasets with more than 3 dimensions
  type AdditionalCoordinate = { name: string; value: number };

  type BaseMeshUrlDescriptor = {|
    +segmentId: string, // number is supported, too, for legacy reasons. Prefer string to be compatible with 64-bit numbers
    +seedPosition: Vector3,
    +seedAdditionalCoordinates?: AdditionalCoordinate[];
  |};
  type AdHocMeshUrlDescriptor = {|
    ...BaseMeshUrlDescriptor,
    +isPrecomputed: false,
    mappingName: ?string,
    mappingType: ?MappingType,
  |};
  type PrecomputedMeshUrlDescriptor = {|
    ...BaseMeshUrlDescriptor,
    +isPrecomputed: true,
    meshFileName: string,
  |};
  type MeshUrlDescriptor = AdHocMeshUrlDescriptor | PrecomputedMeshUrlDescriptor;

  // Describes the camera of the 3D viewport (position, orientation and zoom).
  type TdCamera = {|
    +position: Vector3,
    +up: Vector3,
    +left: number,
    +right: number,
    +top: number,
    +bottom: number,
  |};

  type UrlStateByLayer = {
    [layerName: string]: {
      meshInfo?: {
        meshFileName: ?string,
        meshes: Array<MeshUrlDescriptor>,
      },
      mappingInfo?: {
        mappingName: string,
        mappingType: MappingType,
        agglomerateIdsToImport?: Array<number>,
      },
      connectomeInfo?: {
        connectomeName: string,
        agglomerateIdsToImport?: Array<number>,
      },
      isDisabled?: boolean,
    },
  };

  type UrlManagerState = {|
    position?: Vector3,
    mode?: ViewMode,
    zoomStep?: number,
    activeNode?: number,
    rotation?: Vector3,
    stateByLayer?: UrlStateByLayer,
    additionalCoordinates?: AdditionalCoordinate[];
    nativelyRenderedLayerName?: string | null;
    clippingDistance?: number;
    clipSkeletonToCurrentSection?: boolean;
    tdCamera?: TdCamera,
  |};

  ```
</details>


To avoid creating annotations in advance when you create links programmatically, use a sandbox annotation. A sandbox annotation is always accessible through the same URL and offers all annotation features, but changes are not saved. Users can copy the current state to their account at any time. The sandbox can be accessed at `<webknossos_host>/datasets/<organization>/<dataset>/sandbox/skeleton`.

## Team Sharing & Collaboration

In addition to sharing your annotation via a link, you can list it in the `Annotations` tab of your colleagues' dashboards.
This is the simplest way to share an annotation with a whole team, either for review (read-only) or to let several people work on the same annotation.

To share an annotation with a certain team, follow these steps:

1. Open your annotation.
2. Select `Menu > Share` in the [toolbar](../ui/toolbar.md).
3. Under `Team Sharing`, select the teams from the dropdown menu.

![Enable Team Sharing for your annotation](../images/sharing_modal_team.png)

The annotation is then listed in the [`Annotations` tab](../dashboard/index.md#annotations) of your dashboard and of the dashboards of all team members who can also access its dataset. Team members for whom the annotation newly appears are notified by email. By default, team sharing is read-only, i.e., other team members can't modify your annotation.

To work on the same annotation together with your team, allow modifications: In the sharing dialog, select `Everybody who can view` under `Who can edit this annotation?`.

### Exclusive Editing (default)

![Enable Team for others for your annotation](../images/sharing_modal_editing.png)

By default, only one collaborator can actively make changes to a shared annotation at a time.
While a collaborator is editing, WEBKNOSSOS locks the annotation to that person; everyone else sees the annotation as read-only along with the name of the person currently editing, so that collaborators can coordinate manually.
Once the current editor stops working on the annotation (e.g., by closing the tab), the lock is released and another collaborator can take over.

WEBKNOSSOS does not resolve changes made by multiple people annotating truly simultaneously in this mode, so please coordinate with your collaborators (e.g., by taking turns) to avoid data loss or inconsistencies.

### Simultaneous Editing (Experimental)

!!! warning "Experimental Feature"
    Simultaneous editing (also called "live collaboration") is experimental and under active development. We cannot guarantee complete data consistency. If you try it out, we are happy to hear your feedback.

In addition to exclusive editing, WEBKNOSSOS offers an experimental mode in which multiple collaborators can edit the same annotation at the same time, without waiting for a lock. Changes made by one collaborator are periodically synced to every other collaborator who currently has the annotation open.

To enable simultaneous editing:

1. Activate an [ID mapping](../proofreading/segmentation_mappings.md) and perform and save at least one [proofreading](../proofreading/proofreading_tool.md) action (merge or split). This is currently a prerequisite for enabling simultaneous editing.
2. Open the sharing dialog and set `Who can edit this annotation?` to `Everybody who can view`.
3. Check `Yes, allow simultaneous editing`, which is marked with an `Experimental` tag.

Current limitations of simultaneous editing:

- **Only the [proofreading tool](../proofreading/proofreading_tool.md) is supported.** While simultaneous editing is enabled, regular skeleton editing and volume brushing/tracing tools are disabled for all collaborators; only merging/splitting agglomerates via proofreading remains possible.
- **Adding, deleting, or converting annotation layers is disabled.** This includes adding a new volume or skeleton annotation layer, deleting a layer, converting a read-only segmentation layer into an editable one, merging a volume layer with its fallback layer, and importing a volume tracing. These changes cannot be safely combined with other collaborators' concurrent edits. The corresponding buttons are shown as disabled with an explanation. If you need to make such a change, temporarily disable simultaneous editing in the sharing settings, perform the change, and enable it again afterward (or ask the annotation's owner if you don't have the permissions).
- **Undo/redo is disabled.** Use `Version History` from the menu next to the `Save` button instead. Since restoring an older version discards any pending changes of all collaborators, you will be asked to confirm before it happens. Once confirmed, WEBKNOSSOS reloads the annotation for every collaborator who currently has it open, including yourself.
- Support for further annotation types (e.g., bounding boxes, general skeleton and volume annotation) is planned but not yet available.

Even with simultaneous editing enabled, we recommend coordinating with your collaborators (e.g., by working on separate areas of the dataset) to avoid confusing conflicts.

Each collaborator's view configuration — including layer visibility, opacity, colors, and other display settings — is stored independently per user. Changing which layers are visible or adjusting rendering settings in a shared annotation only affects your own view and does not change what other collaborators see. When a user opens a shared annotation for the first time, the annotation owner's view configuration is used as the initial default.

!!! info
    In addition to the integrated Sharing features, you can also [download annotations](../volume_annotation/import_export.md) and send them via email to collaborators.
