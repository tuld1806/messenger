import importlib.util
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('bootstrap',pathlib.Path(__file__).parents[1]/'kaggle/bootstrap.py')
bootstrap=importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)

class BootstrapV2Tests(unittest.TestCase):
    def controller(self, root):
        obj=bootstrap.KaggleLoad.__new__(bootstrap.KaggleLoad)
        obj.root=pathlib.Path(root); obj.env={'LOAD_ARTIFACT_ROOT':str(obj.root/'artifacts')}; obj.commit='a'*40
        obj.rows=[{'scenario':'hot-room-chat','users':100,'repetition':1,'runId':'fresh-hot-100-r1','status':'NOT RUN'}]
        obj.run_prefix='fresh'; obj.pg=None; obj.pg_log=None
        return obj
    def test_v2_run_has_fixed_deadlines_and_calibration_timing(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root); calls=[]
            obj.cli=lambda *args:calls.append(args)
            obj.run_one('hot-room-chat',100,'calibration',kind='calibration')
            run=next(c for c in calls if c[0]=='run')
            for flag,value in [('--measurement-version','2'),('--workers','2'),('--timeout-seconds','5'),('--observation-seconds','30'),('--kind','calibration'),('--warmup-seconds','15'),('--measure-seconds','30')]:
                self.assertEqual(run[run.index(flag)+1],value)
            self.assertNotIn('--drain-seconds',run)
    def test_matrix_is_gated_by_qualification(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root);calls=[]
            def run_one(scenario,users,run_id,*,kind):
                calls.append(kind)
                self.write_gate_evidence(obj,run_id,kind=kind,quality_changes={'generatorQualified':False} if kind == 'calibration' else None)
            obj.run_one=run_one
            with self.assertRaisesRegex(RuntimeError,'qualification'):obj.run(matrix=True)
            self.assertEqual(calls,['smoke']*3+['calibration'])
            self.assertEqual(obj.rows[0]['status'],'NOT RUN')
    def test_subset_selection_rejects_unknown_and_does_not_rewrite_other_rows(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root)
            obj.rows.append({'runId':'other','status':'NOT RUN','scenario':'read-api','users':50,'repetition':1})
            self.assertEqual([r['runId'] for r in obj.select_rows(['other'])],['other'])
            with self.assertRaises(ValueError): obj.select_rows(['missing'])
    def test_quality_gate_preserves_application_failures_as_results(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root); folder=pathlib.Path(obj.env['LOAD_ARTIFACT_ROOT'])/'cal'; folder.mkdir(parents=True)
            quality={'measurementVersion':2,'evidenceComplete':True,'generatorQualified':True,'correctnessPassed':False,'executionStatus':'DONE'}
            (folder/'measurement-quality.json').write_text(json.dumps(quality))
            (folder/'report.json').write_text(json.dumps({'measurementVersion':2,'executionStatus':'DONE','evidenceComplete':True,'generatorQualified':True,'correctnessPassed':False,'status':'FAILED','monitor':{'evidenceComplete':True}}))
            (folder/'monitor-summary.json').write_text(json.dumps({'measurementVersion':2,'evidenceComplete':True}))
            obj.require_qualification('cal')
            quality['generatorQualified']=False
            (folder/'measurement-quality.json').write_text(json.dumps(quality))
            with self.assertRaises(RuntimeError):obj.require_qualification('cal')
    def test_existing_status_is_never_overwritten_on_new_controller(self):
        with tempfile.TemporaryDirectory() as root:
            target=pathlib.Path(root)/'kaggle-matrix-status.json';target.write_text('keep')
            with patch.object(pathlib.Path,'is_relative_to',return_value=True):
                with self.assertRaisesRegex((RuntimeError,ValueError),'workspace|Workspace'):
                    bootstrap.KaggleLoad(root,root,'a'*40)
            self.assertEqual(target.read_text(),'keep')
    def test_actual_postmaster_pid_is_read_instead_of_runuser_pid(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root);obj.data=pathlib.Path(root)
            (obj.data/'postmaster.pid').write_text('12345\n/owned/data\n')
            with patch.object(bootstrap.os,'kill') as kill:
                self.assertEqual(obj.postmaster_pid(),12345)
                kill.assert_called_once_with(12345,0)
    def test_status_write_is_atomic_and_keeps_nonselected_rows(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root)
            obj.write_status()
            data=json.loads((obj.root/'kaggle-matrix-status.json').read_text())
            self.assertEqual(data['measurementVersion'],2)
            self.assertEqual(data['rows'][0]['status'],'NOT RUN')
            self.assertFalse(list(obj.root.glob('*.tmp')))
    def test_no_matrix_still_runs_calibration_gate(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root);calls=[]
            def run_one(scenario,users,run_id,*,kind):
                calls.append(('run',kind))
                self.write_gate_evidence(obj,run_id,kind=kind)
            obj.run_one=run_one
            actual_gate=obj.require_qualification
            def recording_gate(run_id,kind='calibration'):
                calls.append(('gate',kind))
                return actual_gate(run_id,kind=kind)
            obj.require_qualification=recording_gate
            obj.run(matrix=False)
            self.assertEqual(calls,[('run','smoke'),('gate','smoke')]*3+[('run','calibration'),('gate','calibration')])
    def test_final_report_or_monitor_failure_blocks_even_when_raw_quality_passes(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root);folder=pathlib.Path(obj.env['LOAD_ARTIFACT_ROOT'])/'cal';folder.mkdir(parents=True)
            quality={'measurementVersion':2,'executionStatus':'DONE','evidenceComplete':True,'generatorQualified':True}
            (folder/'measurement-quality.json').write_text(json.dumps(quality))
            healthy={'measurementVersion':2,'executionStatus':'DONE','evidenceComplete':True,'generatorQualified':True,'status':'DONE','monitor':{'evidenceComplete':True}}
            for change in [{'executionStatus':'FAILED'},{'evidenceComplete':False},{'monitor':{'evidenceComplete':False}},{'generatorQualified':False}]:
                with self.subTest(change=change):
                    (folder/'report.json').write_text(json.dumps({**healthy,**change}))
                    (folder/'monitor-summary.json').write_text(json.dumps({'measurementVersion':2,'evidenceComplete':True}))
                    with self.assertRaises(RuntimeError):obj.require_qualification('cal')
            (folder/'report.json').write_text(json.dumps(healthy))
            (folder/'monitor-summary.json').write_text(json.dumps({'measurementVersion':2,'evidenceComplete':False}))
            with self.assertRaises(RuntimeError):obj.require_qualification('cal')
    def test_missing_final_report_blocks_even_when_raw_quality_passes(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root);folder=pathlib.Path(obj.env['LOAD_ARTIFACT_ROOT'])/'cal';folder.mkdir(parents=True)
            (folder/'measurement-quality.json').write_text(json.dumps({'measurementVersion':2,'executionStatus':'DONE','evidenceComplete':True,'generatorQualified':True}))
            with self.assertRaises(RuntimeError):obj.require_qualification('cal')
    def write_gate_evidence(self, obj, run_id, *, kind='smoke', quality_changes=None, report_changes=None, monitor_changes=None):
        folder=pathlib.Path(obj.env['LOAD_ARTIFACT_ROOT'])/run_id
        folder.mkdir(parents=True,exist_ok=True)
        qualified=None if kind == 'smoke' else True
        quality={'measurementVersion':2,'executionStatus':'DONE','evidenceComplete':True,'generatorQualified':qualified,'correctnessPassed':False,**(quality_changes or {})}
        report={'measurementVersion':2,'executionStatus':'DONE','evidenceComplete':True,'generatorQualified':qualified,'correctnessPassed':False,'status':'FAILED','monitor':{'evidenceComplete':True},**(report_changes or {})}
        monitor={'measurementVersion':2,'evidenceComplete':True,**(monitor_changes or {})}
        for name,value in [('measurement-quality.json',quality),('report.json',report),('monitor-summary.json',monitor)]:
            (folder/name).write_text(json.dumps(value))
        return folder
    def test_smoke_gate_allows_null_qualification_and_application_correctness_failure(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root)
            folder=self.write_gate_evidence(obj,'smoke')
            quality=obj.require_qualification('smoke',kind='smoke')
            self.assertIsNone(quality['generatorQualified'])
            report=json.loads((folder/'report.json').read_text())
            self.assertEqual(report['status'],'FAILED')
            self.assertFalse(report['correctnessPassed'])
            self.assertIsNone(report['generatorQualified'])
    def test_smoke_gate_requires_execution_evidence_and_both_monitors(self):
        cases=[{'quality_changes':{'executionStatus':'FAILED'}},
               {'quality_changes':{'evidenceComplete':False}},
               {'report_changes':{'executionStatus':'FAILED'}},
               {'report_changes':{'evidenceComplete':False}},
               {'report_changes':{'monitor':{'evidenceComplete':False}}},
               {'monitor_changes':{'evidenceComplete':False}}]
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root)
            for mutation in cases:
                with self.subTest(mutation=mutation):
                    self.write_gate_evidence(obj,'smoke',**mutation)
                    with self.assertRaises(RuntimeError):obj.require_qualification('smoke',kind='smoke')
    def test_each_incomplete_smoke_stops_before_next_smoke_or_calibration(self):
        for failure_index in range(3):
            with self.subTest(failure_index=failure_index),tempfile.TemporaryDirectory() as root:
                obj=self.controller(root);calls=[]
                def run_one(scenario,users,run_id,*,kind):
                    calls.append((scenario,kind))
                    self.write_gate_evidence(obj,run_id,kind=kind,report_changes={'evidenceComplete':False} if scenario == bootstrap.SCENARIOS[failure_index] else None)
                obj.run_one=run_one
                with self.assertRaises(RuntimeError):obj.run(matrix=True)
                self.assertEqual(calls,[(scenario,'smoke') for scenario in bootstrap.SCENARIOS[:failure_index+1]])
                self.assertEqual(obj.rows[0]['status'],'NOT RUN')
    def test_missing_smoke_final_report_blocks_calibration(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root);calls=[]
            def run_one(scenario,users,run_id,*,kind):
                calls.append(kind)
                folder=self.write_gate_evidence(obj,run_id,kind=kind)
                (folder/'report.json').unlink()
            obj.run_one=run_one
            with self.assertRaises(RuntimeError):obj.run(matrix=True)
            self.assertEqual(calls,['smoke'])
    def test_complete_smokes_with_null_qualification_reach_calibration(self):
        with tempfile.TemporaryDirectory() as root:
            obj=self.controller(root);calls=[]
            def run_one(scenario,users,run_id,*,kind):
                calls.append(kind)
                self.write_gate_evidence(obj,run_id,kind=kind)
            obj.run_one=run_one
            obj.run(matrix=False)
            self.assertEqual(calls,['smoke']*3+['calibration'])
    def test_every_gate_artifact_must_explicitly_use_measurement_version_2(self):
        for kind in ('smoke','calibration','baseline'):
            for artifact in ('quality','report','monitor'):
                for version in (1,None,'2'):
                    with self.subTest(kind=kind,artifact=artifact,version=version),tempfile.TemporaryDirectory() as root:
                        obj=self.controller(root)
                        self.write_gate_evidence(obj,'run',kind=kind,**{artifact+'_changes':{'measurementVersion':version}})
                        with self.assertRaises(RuntimeError):obj.require_qualification('run',kind=kind)
if __name__=='__main__':unittest.main()
