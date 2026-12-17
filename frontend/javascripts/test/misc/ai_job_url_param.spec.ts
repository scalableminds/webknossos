import { PricingPlanEnum } from "admin/organization/pricing_plan_utils";
import dummyOrga from "test/fixtures/dummy_organization";
import { type APIDataStore, APIJobCommand, type APIOrganization } from "types/api_types";
import { getAvailableAIJobDrawerTabs } from "viewer/view/ai_jobs/ai_job_url_param";
import { describe, expect, it } from "vitest";

const teamOrga: APIOrganization = { ...dummyOrga, pricingPlan: PricingPlanEnum.Team };

const dataStoreWithJobs = (jobs: APIJobCommand[]): APIDataStore => ({
  name: "localhost",
  url: "http://localhost:9000",
  allowsUpload: true,
  jobsEnabled: true,
  jobsSupportedByAvailableWorkers: jobs,
});

describe("getAvailableAIJobDrawerTabs", () => {
  it("offers only the alignment tab if the worker only runs alignments", () => {
    expect(
      getAvailableAIJobDrawerTabs(dataStoreWithJobs([APIJobCommand.ALIGN_SECTIONS]), teamOrga),
    ).toEqual(["open_ai_alignment"]);
  });

  it("offers all tabs in drawer order if the worker supports all AI jobs", () => {
    expect(
      getAvailableAIJobDrawerTabs(
        dataStoreWithJobs([
          APIJobCommand.ALIGN_SECTIONS,
          APIJobCommand.TRAIN_INSTANCE_MODEL,
          APIJobCommand.INFER_MITOCHONDRIA,
        ]),
        teamOrga,
      ),
    ).toEqual(["open_ai_inference", "open_ai_training", "open_ai_alignment"]);
  });

  it("offers no tab if the pricing plan allows no jobs", () => {
    expect(
      getAvailableAIJobDrawerTabs(dataStoreWithJobs([APIJobCommand.ALIGN_SECTIONS]), {
        ...teamOrga,
        pricingPlan: PricingPlanEnum.OpenSource,
      }),
    ).toEqual([]);
  });
});
