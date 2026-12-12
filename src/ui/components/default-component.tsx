import { Box, type SuspendTerminal, Text, useApp, useInput, useStdout } from 'ink';
import SelectInput from './widgets/SelectInput.js';
import { EventEmitter } from 'node:events';
import React, { useLayoutEffect, useState } from 'react';

import { ApplyResult } from '../../entities/apply-result.js';
import { type Notice } from '../../notices/notice-evaluator.js';
import { Plan, ResourcePlan } from '../../entities/plan.js';
import { prettyFormatResourcePlan } from '../plan-pretty-printer.js';
import type { ApprovalMessage } from '../template-command-formatter.js';
import { allowanceText, diagnosePrivacyNote, type DiagnoseRequest, diagnoseQuestion } from '../../diagnose/diagnose-request.js';
import { FileModificationResult } from '../../generators/index.js';
import { ImportResult } from '../../orchestrators/import.js';
import { RenderEvent } from '../reporters/reporter.js';
import { RenderStatus, store, useAtomValue } from '../store/index.js';
import { StaticOutput } from './static-output.js';
import { useTerminalSize } from '../hooks/use-terminal-size.js';
import type { VariableForm, VariablePromptRequest } from '../../variables/variable-resolver.js';
import { VariableFormPrompt } from './variable-form/variable-form.js';
import type { BrowseRequest } from '../../browse/browser.js';
import { BrowserPrompt } from './browser/browser.js';
import { FileModificationDisplay } from './file-modification/file-modification.js';
import { ImportResultComponent } from './import/import-result.js';
import { ImportWarning } from './import/import-warning.js';
import { InitBanner } from './init/InitBanner.js';
import { MultiSelect } from './multi-select/MultiSelect.js';
import { ParameterList, ParameterListProps } from './parameter-list/parameter-list.js';
import { PlanComponent } from './plan/plan.js';
import { ProgressDisplay } from './progress/progress-display.js';
import { VariablePrompt } from './widgets/VariablePrompt.js';
import { MUTED, STEP_QUESTION, Step, WARNING } from '../theme.js';
import { ApplyComplete } from './widgets/ApplyComplete.js';
import { DestroyItemsPrompt } from './widgets/DestroyItemsPrompt.js';
import type { DestroyItemsRequest } from '../../orchestrators/destroy-items.js';
import type { UninstallCandidate } from '../../orchestrators/uninstall-scan.js';
import { NoticeList } from './widgets/NoticeList.js';
import { PromptPressKeyToContinue } from './widgets/PromptPressKeyToContinue.js';
import { SudoPasswordInput } from './widgets/SudoPasswordInput.js';
import { TextInput } from './widgets/TextInput.js';

/**
 * Commands and changes of templates to approve, then Yes / No. An approval taller than the terminal is printed once
 * above (the terminal's scrollback has all of it) and only the question is redrawn: redrawing it would push its top out
 * of the screen, where it can't be read or erased. Decided when it appears, so a resize doesn't show it twice.
 */
export function ApprovalPrompt(props: { approval: ApprovalMessage; onAnswer: (approved: boolean) => void; rows: number }) {
  const { approval } = props;
  const [fits] = useState(() => approval.lines.length + APPROVAL_CHROME_ROWS <= props.rows);
  const details = <Step title={approval.title}>
    {['', ...approval.lines, ''].map((line, idx) => <Text key={idx}>{line || ' '}</Text>)}
  </Step>;

  return <Box flexDirection="column">
    {fits ? details : <StaticOutput items={[approval]}>{() => details}</StaticOutput>}
    <Step end symbol={STEP_QUESTION} title={<Text bold>{approval.question}</Text>}>
      <SelectInput items={[
        { label: 'Yes', value: 'yes' },
        { label: 'No', value: 'no' },
      ]} onSelect={(value) => props.onAnswer(value.value === 'yes')}/>
    </Step>
  </Box>;
}

/** Rows of the approval besides its lines: the title, the blank lines around them, the question and Yes / No, the top margin, one spare */
const APPROVAL_CHROME_ROWS = 8;

export function DefaultComponent(props: {
  emitter: EventEmitter
  onSuspendTerminalReady?: (suspendTerminal: SuspendTerminal) => void
  onWriteReady?: (write: (data: string) => void) => void
}) {
  const { emitter, onSuspendTerminalReady, onWriteReady } = props
  const { suspendTerminal } = useApp();
  const renderState = useAtomValue(store.renderState);
  const { status: renderStatus, data: renderData } = renderState;
  const { write } = useStdout();
  const { rows } = useTerminalSize();

  // The reporter's app doesn't exit on Ctrl+C by itself (exitOnCtrlC: false): the values form, the variable form and the
  // browser cancel with it. Elsewhere it exits like before (the reporter then exits the process). Not while nothing is shown, so the
  // terminal stays out of raw mode and Ctrl+C is a plain SIGINT there.
  const { exit } = useApp();
  const cancelsWithCtrlC = renderStatus === RenderStatus.PROMPT_PARAMETER_LIST || renderStatus === RenderStatus.PROMPT_BROWSER
    || renderStatus === RenderStatus.PROMPT_VARIABLE_FORM;
  useInput((input, key) => {
    if (key.ctrl && input === 'c') exit();
  }, { isActive: !cancelsWithCtrlC && renderStatus !== RenderStatus.NOTHING });

  // Lets the reporter wait for a render state to be committed before it continues (see DefaultReporter)
  useLayoutEffect(() => {
    emitter.emit(RenderEvent.RENDER_STATE_COMMITTED);
  }, [renderState]);

  useLayoutEffect(() => {
    onWriteReady?.(write);
  }, []);

  useLayoutEffect(() => {
    onSuspendTerminalReady?.(suspendTerminal);
  }, [suspendTerminal]);

  return <Box flexDirection="column" marginTop={1}>
    {
      renderStatus === RenderStatus.DISPLAY_MESSAGE && (
        <Text>{renderData as string}</Text>
      )
    }
    {
      renderStatus === RenderStatus.DISPLAY_NOTICES && (
        <StaticOutput items={[renderData as Notice[]]} style={{ width: '100%' }}>{
          (notices, idx) => <NoticeList key={idx} notices={notices} />
        }</StaticOutput>
      )
    }
    {
      renderStatus === RenderStatus.APPLY_COMPLETE && (
        <StaticOutput items={[renderData as ApplyResult]} style={{ width: '100%' }}>{
          (result, idx) => <ApplyComplete key={idx} result={result} />
        }</StaticOutput>
      )
    }
    {
      renderStatus === RenderStatus.PROGRESS && (
        <ProgressDisplay emitter={emitter} />
      )
    }
    {
      renderStatus === RenderStatus.DISPLAY_PLAN && <StaticOutput items={[renderData as Plan]} style={{ width: '100%' }}>{
        (plan, idx) => <PlanComponent key={idx} plan={plan}/>
      }</StaticOutput>
    }
    {
      renderStatus === RenderStatus.PLUGIN_ERROR && (
        <StaticOutput items={[renderData as string[]]} style={{ width: '100%' }}>{
          (messages, idx) => (
            <Box key={idx} flexDirection="column" marginTop={1}>
              {messages.map((msg, i) => <Text key={i} color="red">{msg}</Text>)}
            </Box>
          )
        }</StaticOutput>
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_CONFIRMATION && (
        <Step end symbol={STEP_QUESTION} title={<Text bold>{renderData as string}</Text>}>
          <SelectInput items={[
            { label: 'Yes', value: 'yes' },
            { label: 'No', value: 'no' },
          ]} onSelect={(value) => emitter.emit(RenderEvent.PROMPT_RESULT, value.value === 'yes')}/>
        </Step>
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_APPROVAL && (
        <ApprovalPrompt
          approval={renderData as ApprovalMessage}
          key={JSON.stringify(renderData)}
          onAnswer={(approved) => emitter.emit(RenderEvent.PROMPT_RESULT, approved)}
          rows={rows}
        />
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_DIAGNOSE && (
        <DiagnosePrompt emitter={emitter} request={renderData as DiagnoseRequest} />
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_OPTIONS && (
        <Box flexDirection="column" key={(renderData as { message: string }).message}>
          <Text>{(renderData as { message: string, options: string[] }).message}</Text>
          {/* Do not use the Select from @inkjs/ui. There is a crazy memory error that causes with no stack-trace */}
          <SelectInput items={
            (renderData as { message: string, options: string[] }).options.map((option) => ({
              label: option, value: option
            }))
          } reservedRows={(renderData as { message: string }).message.split('\n').length + 2} onSelect={(value) => emitter.emit(RenderEvent.PROMPT_RESULT, structuredClone(value.value))}/>
        </Box>
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_DESTROY_ITEMS && (
        <DestroyItemsPrompt
          key={(renderData as DestroyItemsRequest).resourceId}
          onSubmit={(selection) => emitter.emit(RenderEvent.PROMPT_RESULT, selection)}
          request={renderData as DestroyItemsRequest}
        />
      )
    }
    {
      renderStatus === RenderStatus.SUDO_PROMPT && (
        <SudoPasswordInput
          key={ (renderData as { attemptCount: number }).attemptCount}
          title={(renderData as { title?: string }).title}
          hasError={(renderData as { hasError: boolean }).hasError}
          cancellable={(renderData as { cancellable: boolean }).cancellable}
          savable={(renderData as { savable: boolean }).savable}
          onSubmit={(password, save) => emitter.emit(RenderEvent.SUDO_PROMPT_RESULT, { password, save })}
          onCancel={() => emitter.emit(RenderEvent.SUDO_PASSWORD_CANCEL)}
        />
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_PARAMETER_LIST && (
        <ParameterList
          {...renderData as Omit<ParameterListProps, 'onCancel' | 'onSubmit'>}
          onCancel={() => emitter.emit(RenderEvent.PROMPT_PARAMETER_LIST_RESULT, null)}
          onSubmit={(values) => emitter.emit(RenderEvent.PROMPT_PARAMETER_LIST_RESULT, values)}
        />
      )
    }
    {
      renderStatus === RenderStatus.DISPLAY_IMPORT_RESULT && (
        <StaticOutput items={[renderData as { importResult: ImportResult; showConfigs: boolean }]} style={{ width: '100%' }}>{
          (renderData, idx) => <ImportResultComponent importResult={renderData.importResult} key={idx} showConfigs={renderData.showConfigs} />
        }</StaticOutput>
      )
    }
    {
      renderStatus === RenderStatus.DISPLAY_FILE_MODIFICATION && (
        <StaticOutput items={[renderData as Array<{ file: string; modification: FileModificationResult }>]} style={{ width: '100%' }}>{
          (data, idx) => <FileModificationDisplay data={data} key={idx}/>
        }</StaticOutput>
      )
    }
    {
      renderStatus === RenderStatus.IMPORT_PROMPT_WARNING && (
        <ImportWarning emitter={emitter} renderData={renderData as any} />
      )
    }
    {
      renderStatus === RenderStatus.DISPLAY_INIT_BANNER && (
        <InitBanner emitter={emitter} />
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_INIT_RESULT_SELECTION && (
        <Box flexDirection='column'>
          <Box flexDirection='column' marginBottom={1}>
            <Text bold>{`Codify found ${(renderData as string[]).length} supported resources on your system.`}</Text>
            <Text>Select the ones to import:</Text>
          </Box>
          <MultiSelect
            defaultSelected={(renderData as string[]).map((o) => ({ label: o, value: o }))}
            items={(renderData as string[]).map((o) => ({ label: o, value: o })).sort((a, b) => a.label.localeCompare(b.label))}
            // The two lines above, their margin, the reporter's top margin and a spare row
            reservedRows={5}
            onSubmit={(result: unknown[]) => emitter.emit(RenderEvent.PROMPT_RESULT, result.map((r: any) => r?.label))}
          />
        </Box>
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_UNINSTALL_SELECTION && (
        <Box flexDirection='column'>
          <Box flexDirection='column' marginBottom={1}>
            <Text bold>{`Codify found ${(renderData as UninstallCandidate[]).length} things on this machine that it can uninstall.`}</Text>
            <Text>Tick the ones to uninstall (you approve the plan before anything is removed):</Text>
          </Box>
          <MultiSelect
            allowSelectAll={false}
            items={(renderData as UninstallCandidate[]).map((c) => ({ label: c.type, value: c.type, description: c.description }))}
            reservedRows={5}
            onSubmit={(result) => emitter.emit(RenderEvent.PROMPT_RESULT, result.map((r) => r.value))}
          />
        </Box>
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_INPUT && (
        <Box flexDirection='column'>
          <Text bold>{(renderData as any).prompt}</Text>
          { (renderData as any).error && (<Text color={WARNING}>{(renderData as any).error}</Text>) }
          <TextInput key={(renderData as any).id} onSubmit={(result) => emitter.emit(RenderEvent.PROMPT_RESULT, result)} placeholder={(renderData as any).placeholder} />
        </Box>
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_VARIABLE_FORM && (
        <VariableFormPrompt
          form={renderData as VariableForm}
          // A new form for every file (and template)
          key={JSON.stringify([(renderData as VariableForm).scope, (renderData as VariableForm).location])}
          onCancel={() => emitter.emit(RenderEvent.PROMPT_RESULT, null)}
          onSubmit={(answers) => emitter.emit(RenderEvent.PROMPT_RESULT, answers)}
        />
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_VARIABLE && (
        <VariablePrompt
          // A new prompt for every variable (and every retry) so that the input starts empty
          key={JSON.stringify([(renderData as VariablePromptRequest).scope, (renderData as VariablePromptRequest).name, (renderData as VariablePromptRequest).error])}
          onSubmit={(value) => emitter.emit(RenderEvent.PROMPT_RESULT, value)}
          request={renderData as VariablePromptRequest}
        />
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_BROWSER && (
        <BrowserPrompt
          onCancel={() => emitter.emit(RenderEvent.PROMPT_RESULT, null)}
          onSelect={(items) => emitter.emit(RenderEvent.PROMPT_RESULT, items)}
          request={renderData as BrowseRequest}
        />
      )
    }
    {
      renderStatus === RenderStatus.PROMPT_PRESS_KEY_TO_CONTINUE && (
        <PromptPressKeyToContinue message={renderData as string | undefined} onInput={() => emitter.emit(RenderEvent.PROMPT_RESULT)} />
      )
    }
  </Box>
}

function DiagnosePrompt(props: { emitter: EventEmitter; request: DiagnoseRequest }) {
  const allowance = allowanceText(props.request.allowance);
  return (
    <Box flexDirection="column" marginTop={1}>
      <Step end symbol={STEP_QUESTION} title={<Text bold>{diagnoseQuestion(props.request)}</Text>}>
        {allowance && <Text>{allowance}</Text>}
        <Text {...MUTED}>{diagnosePrivacyNote(props.request)}</Text>
        <SelectInput items={[
          { label: 'Yes', value: 'yes' },
          { label: 'No', value: 'no' },
          { label: "No, don't ask again", value: 'never' },
        ]} onSelect={(item) => props.emitter.emit(RenderEvent.PROMPT_RESULT, item.value)}/>
      </Step>
    </Box>
  );
}
