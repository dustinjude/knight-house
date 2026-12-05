using UnrealBuildTool;

public class KnightHouseUE5 : ModuleRules
{
	public KnightHouseUE5(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine",
			"InputCore",
			"EnhancedInput",
			"GameplayTags",
			"DeveloperSettings"
		});

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Json",
			"WebSockets",    // pin debugger harness link
			"ImageWrapper",  // JPEG frames for the 30 s replay
			"Slate",
			"SlateCore"      // raw input tap for the replay log
		});
	}
}
