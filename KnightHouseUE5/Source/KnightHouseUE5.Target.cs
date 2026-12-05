using UnrealBuildTool;
using System.Collections.Generic;

public class KnightHouseUE5Target : TargetRules
{
	public KnightHouseUE5Target(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Game;
		DefaultBuildSettings = BuildSettingsVersion.V5;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_5;
		ExtraModuleNames.Add("KnightHouseUE5");
	}
}
