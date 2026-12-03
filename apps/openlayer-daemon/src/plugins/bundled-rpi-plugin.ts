/// <reference path="../bun-file-imports.d.ts" />
import pluginJson from '../../../openlayer-rpi-claude-plugin/.claude-plugin/plugin.json' with { type: 'file' }
import licenseFile from '../../../openlayer-rpi-claude-plugin/LICENSE' with { type: 'file' }
import ciCommitSkill from '../../../openlayer-rpi-claude-plugin/skills/ci-commit/SKILL.md' with { type: 'file' }
import configureWorkspacesSkill from '../../../openlayer-rpi-claude-plugin/skills/configure-workspaces/SKILL.md' with { type: 'file' }
import createDesignDiscussionFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/create-design-discussion/references/design_discussion_final_answer.md' with { type: 'file' }
import createDesignDiscussionFinalAnswerResolved from '../../../openlayer-rpi-claude-plugin/skills/create-design-discussion/references/design_discussion_final_answer_resolved.md' with { type: 'file' }
import createDesignDiscussionTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-design-discussion/references/design_discussion_template.md' with { type: 'file' }
import createDesignDiscussionShowMeReference from '../../../openlayer-rpi-claude-plugin/skills/create-design-discussion/references/show-me.md' with { type: 'file' }
import createDesignDiscussionSkill from '../../../openlayer-rpi-claude-plugin/skills/create-design-discussion/SKILL.md' with { type: 'file' }
import createPlanFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/create-plan/references/plan_final_answer.md' with { type: 'file' }
import createPlanFinalAnswerDisabled from '../../../openlayer-rpi-claude-plugin/skills/create-plan/references/plan_final_answer_disabled.md' with { type: 'file' }
import createPlanFinalAnswerInWorktree from '../../../openlayer-rpi-claude-plugin/skills/create-plan/references/plan_final_answer_in_worktree.md' with { type: 'file' }
import createPlanTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-plan/references/plan_template.md' with { type: 'file' }
import createPlanSkill from '../../../openlayer-rpi-claude-plugin/skills/create-plan/SKILL.md' with { type: 'file' }
import createPrdFinalAnswerResolved from '../../../openlayer-rpi-claude-plugin/skills/create-prd/references/prd_final_answer_resolved.md' with { type: 'file' }
import createPrdTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-prd/references/prd_template.md' with { type: 'file' }
import createPrdSkill from '../../../openlayer-rpi-claude-plugin/skills/create-prd/SKILL.md' with { type: 'file' }
import createResearchQuestionsFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/create-research-questions/references/research_questions_final_answer.md' with { type: 'file' }
import createResearchQuestionsTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-research-questions/references/research_questions_template.md' with { type: 'file' }
import createResearchQuestionsSkill from '../../../openlayer-rpi-claude-plugin/skills/create-research-questions/SKILL.md' with { type: 'file' }
import createResearchFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/create-research/references/research_final_answer.md' with { type: 'file' }
import createResearchTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-research/references/research_template.md' with { type: 'file' }
import createResearchSkill from '../../../openlayer-rpi-claude-plugin/skills/create-research/SKILL.md' with { type: 'file' }
import createStructureOutlineShowMeReference from '../../../openlayer-rpi-claude-plugin/skills/create-structure-outline/references/show-me.md' with { type: 'file' }
import createStructureOutlineFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/create-structure-outline/references/structure_outline_final_answer.md' with { type: 'file' }
import createStructureOutlineFinalAnswerInWorktree from '../../../openlayer-rpi-claude-plugin/skills/create-structure-outline/references/structure_outline_final_answer_in_worktree.md' with { type: 'file' }
import createStructureOutlineTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-structure-outline/references/structure_outline_template.md' with { type: 'file' }
import createStructureOutlineSkill from '../../../openlayer-rpi-claude-plugin/skills/create-structure-outline/SKILL.md' with { type: 'file' }
// Note: .html resolves to Bun's HTMLBundle type, but `type: 'file'` yields a path string at runtime.
import createTddArtifactTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-tdd/references/artifact_template.html' with { type: 'file' }
import createTddFinalAnswerResolved from '../../../openlayer-rpi-claude-plugin/skills/create-tdd/references/tdd_final_answer_resolved.md' with { type: 'file' }
import createTddTemplate from '../../../openlayer-rpi-claude-plugin/skills/create-tdd/references/tdd_template.md' with { type: 'file' }
import createTddSkill from '../../../openlayer-rpi-claude-plugin/skills/create-tdd/SKILL.md' with { type: 'file' }
import describePrFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/describe-pr/references/describe_pr_final_answer.md' with { type: 'file' }
import describePrTemplate from '../../../openlayer-rpi-claude-plugin/skills/describe-pr/references/pr_description_template.md' with { type: 'file' }
// Note: .html resolves to Bun's HTMLBundle type, but `type: 'file'` yields a path string at runtime.
import describePrWalkthroughExample from '../../../openlayer-rpi-claude-plugin/skills/describe-pr/references/pr_walkthrough_example.html' with { type: 'file' }
import describePrShowMeReference from '../../../openlayer-rpi-claude-plugin/skills/describe-pr/references/show-me.md' with { type: 'file' }
import describePrInjectWalkthroughDiffsScript from '../../../openlayer-rpi-claude-plugin/skills/describe-pr/scripts/inject-walkthrough-diffs.sh' with { type: 'file' }
import describePrSkill from '../../../openlayer-rpi-claude-plugin/skills/describe-pr/SKILL.md' with { type: 'file' }
import implementOutlineFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/implement-outline/references/implement_outline_final_answer.md' with { type: 'file' }
import implementOutlineSkill from '../../../openlayer-rpi-claude-plugin/skills/implement-outline/SKILL.md' with { type: 'file' }
import implementPlanFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/implement-plan/references/implement_plan_final_answer.md' with { type: 'file' }
import implementPlanSkill from '../../../openlayer-rpi-claude-plugin/skills/implement-plan/SKILL.md' with { type: 'file' }
import iterateDesignDiscussionFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/iterate-design-discussion/references/design_discussion_final_answer.md' with { type: 'file' }
import iterateDesignDiscussionFinalAnswerResolved from '../../../openlayer-rpi-claude-plugin/skills/iterate-design-discussion/references/design_discussion_final_answer_resolved.md' with { type: 'file' }
import iterateDesignDiscussionSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-design-discussion/SKILL.md' with { type: 'file' }
import iterateImplementationFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/iterate-implementation/references/iterate_implementation_final_answer.md' with { type: 'file' }
import iterateImplementationSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-implementation/SKILL.md' with { type: 'file' }
import iteratePlanFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/iterate-plan/references/plan_final_answer.md' with { type: 'file' }
import iteratePlanFinalAnswerDisabled from '../../../openlayer-rpi-claude-plugin/skills/iterate-plan/references/plan_final_answer_disabled.md' with { type: 'file' }
import iteratePlanFinalAnswerInWorktree from '../../../openlayer-rpi-claude-plugin/skills/iterate-plan/references/plan_final_answer_in_worktree.md' with { type: 'file' }
import iteratePlanSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-plan/SKILL.md' with { type: 'file' }
import iteratePrdFinalAnswerResolved from '../../../openlayer-rpi-claude-plugin/skills/iterate-prd/references/prd_final_answer_resolved.md' with { type: 'file' }
import iteratePrdSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-prd/SKILL.md' with { type: 'file' }
import iterateResearchQuestionsFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/iterate-research-questions/references/research_questions_final_answer.md' with { type: 'file' }
import iterateResearchQuestionsSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-research-questions/SKILL.md' with { type: 'file' }
import iterateResearchFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/iterate-research/references/research_final_answer.md' with { type: 'file' }
import iterateResearchSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-research/SKILL.md' with { type: 'file' }
import iterateStructureOutlineFinalAnswer from '../../../openlayer-rpi-claude-plugin/skills/iterate-structure-outline/references/structure_outline_final_answer.md' with { type: 'file' }
import iterateStructureOutlineFinalAnswerInWorktree from '../../../openlayer-rpi-claude-plugin/skills/iterate-structure-outline/references/structure_outline_final_answer_in_worktree.md' with { type: 'file' }
import iterateStructureOutlineSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-structure-outline/SKILL.md' with { type: 'file' }
// Note: .html resolves to Bun's HTMLBundle type, but `type: 'file'` yields a path string at runtime.
import iterateTddArtifactTemplate from '../../../openlayer-rpi-claude-plugin/skills/iterate-tdd/references/artifact_template.html' with { type: 'file' }
import iterateTddFinalAnswerResolved from '../../../openlayer-rpi-claude-plugin/skills/iterate-tdd/references/tdd_final_answer_resolved.md' with { type: 'file' }
import iterateTddSkill from '../../../openlayer-rpi-claude-plugin/skills/iterate-tdd/SKILL.md' with { type: 'file' }
import reviewArtifactCommentsXmlFormat from '../../../openlayer-rpi-claude-plugin/skills/review-artifact-comments/references/comment_xml_format.md' with { type: 'file' }
import reviewArtifactCommentsSkill from '../../../openlayer-rpi-claude-plugin/skills/review-artifact-comments/SKILL.md' with { type: 'file' }
import setupWorktreeSkill from '../../../openlayer-rpi-claude-plugin/skills/setup-worktree/SKILL.md' with { type: 'file' }
import { type BundledPluginFiles, parseBundledFilePath } from './bundled-file'

export const embeddedFiles = {
	LICENSE: licenseFile,

	'.claude-plugin/plugin.json': parseBundledFilePath(pluginJson),

	'skills/configure-workspaces/SKILL.md': configureWorkspacesSkill,

	'skills/create-plan/SKILL.md': createPlanSkill,
	'skills/create-plan/references/plan_template.md': createPlanTemplate,
	'skills/create-plan/references/plan_final_answer.md': createPlanFinalAnswer,
	'skills/create-plan/references/plan_final_answer_disabled.md': createPlanFinalAnswerDisabled,
	'skills/create-plan/references/plan_final_answer_in_worktree.md': createPlanFinalAnswerInWorktree,

	'skills/iterate-plan/SKILL.md': iteratePlanSkill,
	'skills/iterate-plan/references/plan_final_answer.md': iteratePlanFinalAnswer,
	'skills/iterate-plan/references/plan_final_answer_disabled.md': iteratePlanFinalAnswerDisabled,
	'skills/iterate-plan/references/plan_final_answer_in_worktree.md': iteratePlanFinalAnswerInWorktree,

	'skills/create-research/SKILL.md': createResearchSkill,
	'skills/create-research/references/research_template.md': createResearchTemplate,
	'skills/create-research/references/research_final_answer.md': createResearchFinalAnswer,

	'skills/iterate-research/SKILL.md': iterateResearchSkill,
	'skills/iterate-research/references/research_final_answer.md': iterateResearchFinalAnswer,

	'skills/create-research-questions/SKILL.md': createResearchQuestionsSkill,
	'skills/create-research-questions/references/research_questions_template.md': createResearchQuestionsTemplate,
	'skills/create-research-questions/references/research_questions_final_answer.md':
		createResearchQuestionsFinalAnswer,

	'skills/iterate-research-questions/SKILL.md': iterateResearchQuestionsSkill,
	'skills/iterate-research-questions/references/research_questions_final_answer.md':
		iterateResearchQuestionsFinalAnswer,

	'skills/create-design-discussion/SKILL.md': createDesignDiscussionSkill,
	'skills/create-design-discussion/references/design_discussion_template.md': createDesignDiscussionTemplate,
	'skills/create-design-discussion/references/design_discussion_final_answer.md': createDesignDiscussionFinalAnswer,
	'skills/create-design-discussion/references/design_discussion_final_answer_resolved.md':
		createDesignDiscussionFinalAnswerResolved,
	'skills/create-design-discussion/references/show-me.md': createDesignDiscussionShowMeReference,

	'skills/iterate-design-discussion/SKILL.md': iterateDesignDiscussionSkill,
	'skills/iterate-design-discussion/references/design_discussion_final_answer.md': iterateDesignDiscussionFinalAnswer,
	'skills/iterate-design-discussion/references/design_discussion_final_answer_resolved.md':
		iterateDesignDiscussionFinalAnswerResolved,

	'skills/create-structure-outline/SKILL.md': createStructureOutlineSkill,
	'skills/create-structure-outline/references/structure_outline_template.md': createStructureOutlineTemplate,
	'skills/create-structure-outline/references/structure_outline_final_answer.md': createStructureOutlineFinalAnswer,
	'skills/create-structure-outline/references/structure_outline_final_answer_in_worktree.md':
		createStructureOutlineFinalAnswerInWorktree,
	'skills/create-structure-outline/references/show-me.md': createStructureOutlineShowMeReference,

	'skills/iterate-structure-outline/SKILL.md': iterateStructureOutlineSkill,
	'skills/iterate-structure-outline/references/structure_outline_final_answer.md': iterateStructureOutlineFinalAnswer,
	'skills/iterate-structure-outline/references/structure_outline_final_answer_in_worktree.md':
		iterateStructureOutlineFinalAnswerInWorktree,

	'skills/implement-plan/SKILL.md': implementPlanSkill,
	'skills/implement-plan/references/implement_plan_final_answer.md': implementPlanFinalAnswer,

	'skills/implement-outline/SKILL.md': implementOutlineSkill,
	'skills/implement-outline/references/implement_outline_final_answer.md': implementOutlineFinalAnswer,

	'skills/iterate-implementation/SKILL.md': iterateImplementationSkill,
	'skills/iterate-implementation/references/iterate_implementation_final_answer.md': iterateImplementationFinalAnswer,

	'skills/setup-worktree/SKILL.md': setupWorktreeSkill,

	'skills/ci-commit/SKILL.md': ciCommitSkill,

	'skills/describe-pr/SKILL.md': describePrSkill,
	'skills/describe-pr/references/pr_description_template.md': describePrTemplate,
	'skills/describe-pr/references/show-me.md': describePrShowMeReference,
	'skills/describe-pr/references/pr_walkthrough_example.html': parseBundledFilePath(describePrWalkthroughExample),
	'skills/describe-pr/references/describe_pr_final_answer.md': describePrFinalAnswer,
	'skills/describe-pr/scripts/inject-walkthrough-diffs.sh': describePrInjectWalkthroughDiffsScript,

	'skills/review-artifact-comments/SKILL.md': reviewArtifactCommentsSkill,
	'skills/review-artifact-comments/references/comment_xml_format.md': reviewArtifactCommentsXmlFormat,

	'skills/create-prd/SKILL.md': createPrdSkill,
	'skills/create-prd/references/prd_template.md': createPrdTemplate,
	'skills/create-prd/references/prd_final_answer_resolved.md': createPrdFinalAnswerResolved,

	'skills/iterate-prd/SKILL.md': iteratePrdSkill,
	'skills/iterate-prd/references/prd_final_answer_resolved.md': iteratePrdFinalAnswerResolved,

	'skills/create-tdd/SKILL.md': createTddSkill,
	'skills/create-tdd/references/tdd_template.md': createTddTemplate,
	'skills/create-tdd/references/artifact_template.html': parseBundledFilePath(createTddArtifactTemplate),
	'skills/create-tdd/references/tdd_final_answer_resolved.md': createTddFinalAnswerResolved,

	'skills/iterate-tdd/SKILL.md': iterateTddSkill,
	'skills/iterate-tdd/references/artifact_template.html': parseBundledFilePath(iterateTddArtifactTemplate),
	'skills/iterate-tdd/references/tdd_final_answer_resolved.md': iterateTddFinalAnswerResolved,
} satisfies BundledPluginFiles
