import { test, expect } from 'bun:test'
import {
  appBuildCommand,
  builtAppPath,
  reactNativeRunnerSource,
  simulatorCommand,
  spmSetupCommand,
} from '../src/verify/reactNative'

const runner = reactNativeRunnerSource({
  packageName: '@scope/calc',
  appName: 'Consumer',
  reportUrl: 'http://127.0.0.1:4100/',
})

test('the React Native consumer imports the package by name, so exports is what resolves', () => {
  expect(runner).toContain(`require('@scope/calc')`)
  expect(runner).toContain(`require('./verify/cases.mjs')`)
  expect(runner).not.toContain('nitrogen')
})

test('the React Native consumer posts its results, or the error that stopped it, to verify', () => {
  expect(runner).toContain(`fetch('http://127.0.0.1:4100/'`)
  expect(runner).toContain('report({ results })')
  expect(runner).toContain('report({ error:')
  expect(runner).toContain(`typeof value === 'bigint' ? value.toString() : value`)
})

test('the React Native consumer registers the component the app starts', () => {
  expect(runner).toContain(`AppRegistry.registerComponent('Consumer'`)
})

test('loading the package cannot stop the app from reporting', () => {
  expect(runner.indexOf(`require('@scope/calc')`)).toBeGreaterThan(runner.indexOf('async function main'))
})

test('SwiftPM is set up through React Native, without a prompt', () => {
  expect(spmSetupCommand()).toEqual(['npx', 'react-native', 'spm', '--yes'])
})

test('the app is built in Release for the one simulator that was named', () => {
  expect(appBuildCommand({ project: 'ios/Consumer.xcodeproj', scheme: 'Consumer', simulator: 'UDID-1', derivedData: '/work/build' })).toEqual([
    'xcodebuild',
    '-project',
    'ios/Consumer.xcodeproj',
    '-scheme',
    'Consumer',
    '-configuration',
    'Release',
    '-sdk',
    'iphonesimulator',
    '-destination',
    'id=UDID-1',
    '-derivedDataPath',
    '/work/build',
    'ONLY_ACTIVE_ARCH=YES',
    'build',
  ])
  expect(builtAppPath('/work/build', 'Consumer')).toBe('/work/build/Build/Products/Release-iphonesimulator/Consumer.app')
})

test('every simulator command names the simulator', () => {
  expect(simulatorCommand('UDID-1', 'install', '/work/Consumer.app')).toEqual(['xcrun', 'simctl', 'install', 'UDID-1', '/work/Consumer.app'])
  expect(simulatorCommand('UDID-1', 'launch', 'org.example.consumer')).toEqual(['xcrun', 'simctl', 'launch', 'UDID-1', 'org.example.consumer'])
})

test('the Android app is built as a release APK for the ABIs the tarball has, with no Gradle daemon left behind', async () => {
  const { adbCommand, applicationId, builtApkPath, gradleBuildCommand } = await import('../src/verify/reactNative')
  expect(gradleBuildCommand(['arm64-v8a', 'x86_64'])).toEqual([
    './gradlew',
    ':app:assembleRelease',
    '-PreactNativeArchitectures=arm64-v8a,x86_64',
    '--no-daemon',
    '--console=plain',
  ])
  expect(builtApkPath('/work/android')).toBe('/work/android/app/build/outputs/apk/release/app-release.apk')
  expect(applicationId('android {\n    defaultConfig {\n        applicationId "com.example.consumer"\n    }\n}')).toBe('com.example.consumer')
  expect(() => applicationId('android {}')).toThrow(/applicationId/)
  expect(adbCommand('emulator-5554', 'reverse', 'tcp:4100', 'tcp:4100')).toEqual(['adb', '-s', 'emulator-5554', 'reverse', 'tcp:4100', 'tcp:4100'])
})
