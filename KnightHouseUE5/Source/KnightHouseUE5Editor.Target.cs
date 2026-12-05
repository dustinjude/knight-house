using UnrealBuildTool;
using System.Collections.Generic;

public class KnightHouseUE5EditorTarget : TargetRules
{
	public KnightHouseUE5EditorTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Editor;
		DefaultBuildSettings = BuildSettingsVersion.V5;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_5;
		ExtraModuleNames.Add("KnightHouseUE5");
	}
}
